import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import { packlinkClient } from '@/lib/shipping/packlinkClient';
import {
  applyShippingStatusTransition,
  findOrderForEscrow,
  normalizePacklinkEventToShippingStatus,
  releaseEscrowOnDelivery,
} from '@/lib/stripe/escrowRelease';
import {
  cleanText,
} from '@/lib/validation/orderValidation';
import { extractEscrowShippingAndDisputeState } from '@/lib/stripe/escrowState';

function hasValidWebhookSecret(req: NextRequest): boolean {
  const configuredSecrets = [
    process.env.ESCROW_WEBHOOK_SECRET,
    process.env.PACKLINK_WEBHOOK_SECRET,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  ]
    .map((s) => cleanText(s))
    .filter((s) => s.length >= 16);

  if (configuredSecrets.length === 0) return false;

  const authHeader = req.headers.get('authorization') || '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const supplied = cleanText(
    req.headers.get('x-escrow-webhook-secret') ||
      req.headers.get('x-packlink-webhook-secret') ||
      req.headers.get('x-webhook-secret') ||
      bearerToken
  );
  if (!supplied) return false;

  return configuredSecrets.some((secret) => {
    const a = Buffer.from(supplied);
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

/**
 * POST /api/escrow/release-on-delivery
 * Executes `stripe.transfers.create(...)` for `maker_payout_amount` strictly when:
 * - Escrow payment (`escrow_paid`) is confirmed,
 * - No open dispute exists (`status !== 'disputed'` && `shipping_status !== 'disputed'`),
 * - No `stripe_transfer_id` already exists (total idempotency),
 * - Order shipping state is `'delivered'` (certified by webhook / Packlink / authorized update).
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const orderId = cleanText(body?.orderId || body?.rfpId || body?.escrowRoomId);
    const packlinkReference = cleanText(
      body?.packlinkReference || body?.shipmentReference || body?.reference
    );
    const makerStripeAccountId = cleanText(body?.makerStripeAccountId);

    if (!orderId && !packlinkReference) {
      return NextResponse.json(
        {
          success: false,
          code: 'MISSING_ORDER_ID',
          error: 'orderId o packlinkReference obbligatorio per il rilascio Escrow.',
        },
        { status: 400 }
      );
    }

    const isTrustedServerCaller = hasValidWebhookSecret(req);
    let authUser: { id: string; email: string } | null = null;

    if (!isTrustedServerCaller) {
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: body?.accessToken,
        missingTokenMessage:
          'Autenticazione richiesta per verificare e rilasciare i fondi Escrow.',
      });
      if (!authRes.user || authRes.error) {
        return NextResponse.json(
          {
            success: false,
            error: authRes.error || 'Autenticazione richiesta.',
            code: authRes.code || 'auth_required',
          },
          { status: authRes.status || 401 }
        );
      }
      authUser = authRes.user;

      const found = await findOrderForEscrow({
        orderId: orderId || null,
        packlinkReference: packlinkReference || null,
      });
      if (!found) {
        return NextResponse.json(
          { success: false, code: 'ORDER_NOT_FOUND', error: 'Ordine non trovato.' },
          { status: 404 }
        );
      }

      const row = found.row;
      const state = extractEscrowShippingAndDisputeState(row);
      const callerUid = authUser.id.toLowerCase();
      const callerEmail = authUser.email.toLowerCase().trim();
      const isClientOwner =
        String(row.client_id || state.meta.userId || '').toLowerCase() === callerUid ||
        String(row.client_email || state.meta.clientEmail || '').toLowerCase().trim() === callerEmail;
      const isMakerAssigned =
        String(row.maker_id || state.meta.maker_id || state.meta.makerUserId || '').toLowerCase() === callerUid ||
        String(state.meta.makerEmail || '').toLowerCase().trim() === callerEmail;

      if (!isClientOwner && !isMakerAssigned) {
        return NextResponse.json(
          {
            success: false,
            code: 'FORBIDDEN',
            error: 'Accesso negato: non sei autorizzato su questa commessa Escrow.',
          },
          { status: 403 }
        );
      }
    } else if (
      body?.shippingStatus === 'delivered' ||
      normalizePacklinkEventToShippingStatus(body?.status || body?.event) === 'delivered'
    ) {
      // Trusted webhook / server update transitioning to `delivered` and immediately releasing
      const transition = await applyShippingStatusTransition({
        orderId: orderId || null,
        packlinkReference: packlinkReference || null,
        nextShippingStatus: 'delivered',
        trackingNumber: cleanText(body?.trackingNumber) || null,
        trackingUrl: cleanText(body?.trackingUrl) || null,
        carrier: cleanText(body?.carrier) || null,
        triggerSource: cleanText(body?.triggerSource) || 'escrow_release_webhook',
        appOrigin: req.headers.get('origin') || undefined,
      });

      if (!transition.found) {
        return NextResponse.json(
          { success: false, code: 'ORDER_NOT_FOUND', error: 'Ordine non trovato.' },
          { status: 404 }
        );
      }
      if (transition.releaseResult) {
        const res = transition.releaseResult;
        return NextResponse.json(res, { status: res.status });
      }
    }

    // Reconcile/execute strict server-side release (will verify `shipping_status === 'delivered'` + no dispute + no existing transfer)
    const releaseRes = await releaseEscrowOnDelivery({
      orderId: orderId || null,
      packlinkReference: packlinkReference || null,
      triggerSource: isTrustedServerCaller
        ? cleanText(body?.triggerSource) || 'escrow_release_webhook'
        : 'escrow_release_endpoint_sync',
      expectedMakerStripeAccountId: makerStripeAccountId || null,
      verifyCarrierDeliveryWithPacklink: Boolean(
        process.env.PACKLINK_API_KEY && packlinkClient
      ),
      appOrigin: req.headers.get('origin') || undefined,
    });

    return NextResponse.json(releaseRes, { status: releaseRes.status });
  } catch (err: any) {
    console.error('[API /api/escrow/release-on-delivery] Errore:', err);
    return NextResponse.json(
      {
        success: false,
        code: 'ESCROW_RELEASE_ERROR',
        error: err?.message || 'Errore interno durante il rilascio fondi Escrow.',
      },
      { status: 500 }
    );
  }
}
