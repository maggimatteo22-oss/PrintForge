import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { packlinkClient } from '@/lib/shipping/packlinkClient';
import {
  applyShippingStatusTransition,
  normalizePacklinkEventToShippingStatus,
} from '@/lib/stripe/escrowRelease';
import { cleanText } from '@/lib/validation/orderValidation';

function verifyPacklinkWebhookAuth(req: NextRequest, rawBody: string): {
  verifiedBySecret: boolean;
  hasConfiguredSecret: boolean;
} {
  const secret = cleanText(
    process.env.PACKLINK_WEBHOOK_SECRET || process.env.ESCROW_WEBHOOK_SECRET || ''
  );
  if (!secret) {
    return { verifiedBySecret: false, hasConfiguredSecret: false };
  }

  const signatureHeader = cleanText(
    req.headers.get('x-packlink-signature') || req.headers.get('x-webhook-signature')
  );
  if (signatureHeader) {
    const cleanSig = signatureHeader.replace(/^sha256=/i, '');
    const expectedHmac = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(cleanSig);
    const b = Buffer.from(expectedHmac);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { verifiedBySecret: true, hasConfiguredSecret: true };
    }
  }

  const authHeader = req.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const tokenHeader = cleanText(
    req.headers.get('x-packlink-webhook-secret') ||
      req.headers.get('x-escrow-webhook-secret') ||
      bearer ||
      req.nextUrl?.searchParams?.get('secret')
  );

  if (tokenHeader) {
    const a = Buffer.from(tokenHeader);
    const b = Buffer.from(secret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { verifiedBySecret: true, hasConfiguredSecret: true };
    }
  }

  return { verifiedBySecret: false, hasConfiguredSecret: true };
}

/**
 * POST /api/webhooks/packlink
 * Receives Packlink PRO shipment lifecycle webhooks (`in_transit`, `out_for_delivery`,
 * `delivered`), updates Supabase `shipping_status`, and automatically triggers
 * `/api/escrow/release-on-delivery` (`releaseEscrowOnDelivery`) upon `delivered`.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, any>) : {};
    const authCheck = verifyPacklinkWebhookAuth(req, rawBody);

    const dataObj =
      body?.data && typeof body.data === 'object'
        ? (body.data as Record<string, any>)
        : body;

    const packlinkReference = cleanText(
      dataObj?.shipment_reference ||
        dataObj?.reference ||
        dataObj?.shipment_id ||
        body?.shipmentReference ||
        body?.reference
    );
    const orderId = cleanText(
      dataObj?.shipment_custom_reference ||
        dataObj?.orderId ||
        body?.orderId ||
        body?.shipmentId
    );
    const rawEventOrStatus = cleanText(
      body?.event || dataObj?.status || dataObj?.state || body?.status
    );

    if (!packlinkReference && !orderId) {
      return NextResponse.json(
        { success: false, error: 'Missing Packlink reference or orderId in webhook payload.' },
        { status: 400 }
      );
    }

    let normalizedStatus = normalizePacklinkEventToShippingStatus(rawEventOrStatus);
    let trackingNumber =
      cleanText(
        (Array.isArray(dataObj?.tracking_codes) ? dataObj.tracking_codes[0] : '') ||
          dataObj?.carrier_tracking_code ||
          dataObj?.tracking_number ||
          body?.trackingNumber
      ) || null;
    let carrier =
      cleanText(
        dataObj?.carrier || dataObj?.carrier_name || dataObj?.service_name || body?.carrier
      ) || null;
    let trackingUrl =
      cleanText(dataObj?.tracking_url || dataObj?.carrier_tracking_url || body?.trackingUrl) ||
      null;

    // Security check: require webhook secret OR direct authoritative verification against Packlink PRO API
    if (!authCheck.verifiedBySecret) {
      if (authCheck.hasConfiguredSecret) {
        return NextResponse.json(
          { success: false, error: 'Firma o secret webhook Packlink non valida.' },
          { status: 401 }
        );
      }

      if (!process.env.PACKLINK_API_KEY || !packlinkReference) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Webhook non verificabile: configura PACKLINK_WEBHOOK_SECRET o fornisci riferimento verificabile via PACKLINK_API_KEY.',
          },
          { status: 401 }
        );
      }

      const verifiedShipment = await packlinkClient.getShipment(packlinkReference);
      if (!verifiedShipment) {
        return NextResponse.json(
          {
            success: false,
            error: 'Impossibile verificare lo stato spedizione presso le API Packlink PRO.',
          },
          { status: 401 }
        );
      }

      normalizedStatus = normalizePacklinkEventToShippingStatus(
        verifiedShipment.state || verifiedShipment.status
      );
      if (Array.isArray(verifiedShipment.tracking_codes) && verifiedShipment.tracking_codes[0]) {
        trackingNumber = String(verifiedShipment.tracking_codes[0]);
      } else if (verifiedShipment.carrier_tracking_code || verifiedShipment.tracking_number) {
        trackingNumber = String(
          verifiedShipment.carrier_tracking_code || verifiedShipment.tracking_number
        );
      }
      carrier =
        verifiedShipment.carrier ||
        verifiedShipment.carrier_name ||
        verifiedShipment.service_name ||
        carrier;
      trackingUrl = verifiedShipment.tracking_url || trackingUrl;
    }

    if (!normalizedStatus) {
      return NextResponse.json({
        success: true,
        ignored: true,
        reason: `Unmapped Packlink status/event: ${rawEventOrStatus}`,
      });
    }

    const transition = await applyShippingStatusTransition({
      orderId: orderId || null,
      packlinkReference: packlinkReference || null,
      nextShippingStatus: normalizedStatus,
      trackingNumber,
      trackingUrl,
      carrier,
      triggerSource: 'packlink_webhook',
      appOrigin: req.headers.get('origin') || undefined,
    });

    if (!transition.found) {
      return NextResponse.json(
        { success: false, error: 'Ordine associato alla spedizione non trovato.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      orderId: transition.orderId,
      shippingStatus: transition.shippingStatus,
      blockedByDispute: Boolean(transition.blockedByDispute),
      releaseResult: transition.releaseResult || null,
    });
  } catch (err: any) {
    console.error('[Packlink Webhook] Errore:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal Packlink webhook error' },
      { status: 500 }
    );
  }
}
