import { NextRequest, NextResponse } from 'next/server';
import {
  applyShippingStatusTransition,
  normalizePacklinkEventToShippingStatus,
} from '@/lib/stripe/escrowRelease';
import { cleanText } from '@/lib/validation/orderValidation';

export async function POST(req: NextRequest) {
  try {
    const isNonProd = process.env.NODE_ENV !== 'production';
    const configuredSecret = cleanText(
      process.env.PACKLINK_WEBHOOK_SECRET || process.env.ESCROW_WEBHOOK_SECRET || ''
    );
    const suppliedSecret = cleanText(
      req.headers.get('x-escrow-webhook-secret') ||
        req.headers.get('x-packlink-webhook-secret') ||
        (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    );

    if (!isNonProd && (!configuredSecret || suppliedSecret !== configuredSecret)) {
      return NextResponse.json(
        {
          success: false,
          code: 'SIMULATOR_DISABLED_IN_PRODUCTION',
          error:
            'Simulatore di consegna disabilitato in produzione. Usa il webhook reale /api/webhooks/packlink.',
        },
        { status: 403 }
      );
    }

    const { shipmentId, orderId, newStatus } = await req.json();
    const targetOrderId = cleanText(orderId || shipmentId);
    const normalizedShipping = normalizePacklinkEventToShippingStatus(newStatus);

    if (!targetOrderId || !normalizedShipping) {
      return NextResponse.json(
        { success: false, error: 'shipmentId/orderId o newStatus non valido.' },
        { status: 400 }
      );
    }

    const transition = await applyShippingStatusTransition({
      orderId: targetOrderId,
      nextShippingStatus: normalizedShipping,
      triggerSource: 'packlink_simulator',
      appOrigin: req.headers.get('origin') || undefined,
    });

    if (!transition.found) {
      return NextResponse.json(
        { success: false, error: 'Ordine non trovato.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      orderId: transition.orderId,
      status: newStatus,
      shippingStatus: transition.shippingStatus,
      blockedByDispute: Boolean(transition.blockedByDispute),
      releaseResult: transition.releaseResult || null,
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
