import { NextRequest, NextResponse } from 'next/server';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import { findOrderForEscrow, releaseEscrowOnDelivery } from '@/lib/stripe/escrowRelease';
import {
  extractEscrowShippingAndDisputeState,
  isValidLiveStripeAccountId,
} from '@/lib/stripe/escrowState';

/**
 * Executes Stripe Connect Separate-Charges-and-Transfers payout ONLY when:
 * - Escrow payment (`escrow_paid`) is confirmed,
 * - Shipping state is certified `'delivered'`,
 * - No open dispute (`status !== 'disputed' && shipping_status !== 'disputed'`),
 * - No `stripe_transfer_id` already exists (idempotency),
 * - Creator's Stripe Connect account is KYC verified (`payout_verified && payouts_enabled`).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { orderId, amountCents, makerStripeAccountId } = body;

    if (!orderId) {
      return NextResponse.json(
        { error: 'Parametro mancante: orderId obbligatorio.' },
        { status: 400 }
      );
    }

    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage: 'Autenticazione richiesta per autorizzare il rilascio fondi Escrow.',
    });
    const authUser = authRes.user;
    if (!authUser || authRes.error) {
      return NextResponse.json(
        { error: authRes.error, code: authRes.code },
        { status: authRes.status }
      );
    }

    if (makerStripeAccountId && !isValidLiveStripeAccountId(makerStripeAccountId)) {
      return NextResponse.json(
        {
          error:
            'Trasferimento bloccato: identificativo conto Stripe non valido o di test fittizio. Il Creator deve completare la verifica reale su Stripe Connect.',
          code: 'INVALID_STRIPE_ACCOUNT',
          payout_verified: false,
          payouts_enabled: false,
        },
        { status: 403 }
      );
    }

    const found = await findOrderForEscrow({ orderId: String(orderId).trim() });
    if (!found) {
      return NextResponse.json(
        { error: 'Ordine Escrow non trovato su Supabase.', code: 'ORDER_NOT_FOUND' },
        { status: 404 }
      );
    }

    const row = found.row;
    const state = extractEscrowShippingAndDisputeState(row);
    const callerEmail = authUser.email.toLowerCase().trim();
    const isParticipant =
      row.client_id === authUser.id ||
      row.maker_id === authUser.id ||
      (row.client_email && String(row.client_email).toLowerCase().trim() === callerEmail) ||
      (state.meta.makerEmail && String(state.meta.makerEmail).toLowerCase().trim() === callerEmail);

    if (!isParticipant) {
      return NextResponse.json(
        { error: 'Accesso negato: non risulti partecipante autorizzato su questo ordine.' },
        { status: 403 }
      );
    }

    const releaseRes = await releaseEscrowOnDelivery({
      orderId: String(orderId).trim(),
      triggerSource: 'stripe_transfer_api',
      expectedMakerStripeAccountId: makerStripeAccountId || null,
      overrideGrossAmountCents:
        amountCents && Number.isFinite(Number(amountCents))
          ? Math.round(Number(amountCents))
          : null,
      verifyCarrierDeliveryWithPacklink: Boolean(process.env.PACKLINK_API_KEY),
      appOrigin: req.headers.get('origin') || undefined,
    });

    return NextResponse.json(releaseRes, { status: releaseRes.status });
  } catch (error: any) {
    console.error('Errore durante /api/stripe/transfer:', error);
    return NextResponse.json(
      { error: error?.message || 'Errore durante il rilascio dei fondi Escrow su Stripe.' },
      { status: 500 }
    );
  }
}
