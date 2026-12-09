import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  extractTrackingFromPacklinkShipment,
  packlinkClient,
} from '@/lib/shipping/packlinkClient';
import {
  applyShippingStatusTransition,
  findOrderForEscrow,
  normalizePacklinkEventToShippingStatus,
} from '@/lib/stripe/escrowRelease';
import {
  broadcastEscrowRealtimeEvent,
  serializeMergedBroadcastNotes,
  updateOrderRowResilient,
} from '@/lib/stripe/escrowState';
import { cleanText } from '@/lib/validation/orderValidation';

function verifyPacklinkWebhookAuth(req: NextRequest, rawBody: string): {
  verifiedBySecret: boolean;
  hasConfiguredSecret: boolean;
  suppliedInvalidAuth: boolean;
} {
  const secret = cleanText(
    process.env.PACKLINK_WEBHOOK_SECRET || process.env.ESCROW_WEBHOOK_SECRET || ''
  );

  const signatureHeader = cleanText(
    req.headers.get('x-packlink-signature') || req.headers.get('x-webhook-signature')
  );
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

  if (!secret) {
    return {
      verifiedBySecret: false,
      hasConfiguredSecret: false,
      suppliedInvalidAuth: false,
    };
  }

  if (signatureHeader) {
    const cleanSig = signatureHeader.replace(/^sha256=/i, '');
    const expectedHmac = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(cleanSig);
    const b = Buffer.from(expectedHmac);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        verifiedBySecret: true,
        hasConfiguredSecret: true,
        suppliedInvalidAuth: false,
      };
    }
    return {
      verifiedBySecret: false,
      hasConfiguredSecret: true,
      suppliedInvalidAuth: true,
    };
  }

  if (tokenHeader) {
    const a = Buffer.from(tokenHeader);
    const b = Buffer.from(secret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        verifiedBySecret: true,
        hasConfiguredSecret: true,
        suppliedInvalidAuth: false,
      };
    }
    return {
      verifiedBySecret: false,
      hasConfiguredSecret: true,
      suppliedInvalidAuth: true,
    };
  }

  return {
    verifiedBySecret: false,
    hasConfiguredSecret: true,
    suppliedInvalidAuth: false,
  };
}

function extractLabelUrlFromPayload(dataObj: Record<string, any>, body: Record<string, any>): string | null {
  const direct = cleanText(dataObj?.label_url || dataObj?.labelUrl || body?.label_url || body?.labelUrl);
  if (direct) return direct;
  if (Array.isArray(dataObj?.labels) && dataObj.labels.length > 0) {
    const first = dataObj.labels[0];
    const url = typeof first === 'string' ? cleanText(first) : cleanText(first?.url);
    if (url) return url;
  }
  return null;
}

/**
 * POST /api/webhooks/packlink
 * Receives real Packlink PRO shipment lifecycle webhooks (`shipment.label.ready`,
 * `shipment.carrier.picked_up`, `shipment.carrier.in_transit`,
 * `shipment.carrier.out_for_delivery`, `shipment.carrier.delivered`),
 * updates `public.broadcast_requests` (`shipping_status`, `tracking_number`,
 * `tracking_url`, `shipping_label_url`, `shipping_carrier`), and automatically triggers
 * `releaseEscrowOnDelivery` when the carrier scans the parcel as `delivered`.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    let body: Record<string, any> = {};
    if (rawBody) {
      try {
        body = JSON.parse(rawBody) as Record<string, any>;
      } catch {
        return NextResponse.json(
          { success: false, error: 'Payload JSON webhook non valido.' },
          { status: 400 }
        );
      }
    }

    const authCheck = verifyPacklinkWebhookAuth(req, rawBody);
    if (authCheck.suppliedInvalidAuth) {
      return NextResponse.json(
        { success: false, error: 'Firma o secret webhook Packlink non valida.' },
        { status: 401 }
      );
    }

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
        dataObj?.custom_reference ||
        dataObj?.orderId ||
        body?.orderId
    );
    const rawEventOrStatus = cleanText(
      body?.event || dataObj?.event || dataObj?.status || dataObj?.state || body?.status
    );

    let trackingNumber =
      cleanText(
        (Array.isArray(dataObj?.tracking_codes) ? dataObj.tracking_codes[0] : '') ||
          dataObj?.carrier_tracking_code ||
          dataObj?.tracking_number ||
          body?.trackingNumber
      ) || null;
    if (trackingNumber && /^PF-/i.test(trackingNumber)) {
      trackingNumber = null;
    }

    let carrier =
      cleanText(
        dataObj?.carrier || dataObj?.carrier_name || dataObj?.service_name || body?.carrier
      ) || null;
    let trackingUrl =
      cleanText(dataObj?.tracking_url || dataObj?.carrier_tracking_url || body?.trackingUrl) ||
      null;
    let labelUrl = extractLabelUrlFromPayload(dataObj, body);

    if (!packlinkReference && !orderId && !trackingNumber) {
      return NextResponse.json(
        {
          success: false,
          error: 'Missing Packlink reference, trackingNumber, or orderId in webhook payload.',
        },
        { status: 400 }
      );
    }

    let normalizedStatus =
      normalizePacklinkEventToShippingStatus(body?.event) ||
      normalizePacklinkEventToShippingStatus(dataObj?.status || dataObj?.state || body?.status);

    // Security check: if webhook wasn't authenticated via shared secret/HMAC,
    // verify state authoritatively against live Packlink PRO API before modifying escrow state.
    if (!authCheck.verifiedBySecret) {
      if (!packlinkClient.isConfigured() || !packlinkReference) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Webhook non verificabile: configura PACKLINK_WEBHOOK_SECRET oppure fornisci shipment_reference verificabile tramite PACKLINK_API_KEY.',
          },
          { status: 401 }
        );
      }

      const [verifiedShipment, verifiedTrack, verifiedLabels] = await Promise.all([
        packlinkClient.getShipment(packlinkReference),
        packlinkClient.trackShipment(packlinkReference).catch(() => null),
        !labelUrl ? packlinkClient.getLabels(packlinkReference).catch(() => []) : Promise.resolve([]),
      ]);

      if (!verifiedShipment) {
        return NextResponse.json(
          {
            success: false,
            error: 'Impossibile verificare lo stato spedizione presso le API ufficiali Packlink PRO.',
          },
          { status: 401 }
        );
      }

      const ext = extractTrackingFromPacklinkShipment(verifiedShipment);
      const trackHistoryArr: any[] = Array.isArray((verifiedTrack as any)?.history)
        ? (verifiedTrack as any).history
        : Array.isArray(verifiedTrack)
        ? (verifiedTrack as any[])
        : [];
      const latestTrackState =
        trackHistoryArr.length > 0
          ? trackHistoryArr[trackHistoryArr.length - 1]?.description ||
            trackHistoryArr[trackHistoryArr.length - 1]?.status ||
            trackHistoryArr[0]?.status ||
            ''
          : '';

      normalizedStatus =
        normalizePacklinkEventToShippingStatus(ext.status) ||
        normalizePacklinkEventToShippingStatus(latestTrackState) ||
        normalizedStatus;

      if (ext.trackingNumber) trackingNumber = ext.trackingNumber;
      if (ext.carrier) carrier = ext.carrier;
      if (ext.trackingUrl) trackingUrl = ext.trackingUrl;
      if (!labelUrl && verifiedLabels[0]) labelUrl = verifiedLabels[0];
    } else if (packlinkClient.isConfigured() && packlinkReference && (!trackingNumber || !labelUrl)) {
      // Best-effort enrichment via live Packlink PRO API if payload omitted tracking or label PDF URL
      const [liveShipment, liveLabels] = await Promise.all([
        packlinkClient.getShipment(packlinkReference).catch(() => null),
        !labelUrl ? packlinkClient.getLabels(packlinkReference).catch(() => []) : Promise.resolve([]),
      ]);
      if (liveShipment) {
        const ext = extractTrackingFromPacklinkShipment(liveShipment);
        if (!trackingNumber && ext.trackingNumber) trackingNumber = ext.trackingNumber;
        if (!carrier && ext.carrier) carrier = ext.carrier;
        if (!trackingUrl && ext.trackingUrl) trackingUrl = ext.trackingUrl;
      }
      if (!labelUrl && liveLabels[0]) labelUrl = liveLabels[0];
    }

    // Handle pre-transit Packlink events (e.g. `shipment.label.ready`, `shipment.tracking.update`)
    // so generated tracking codes & labels are immediately saved on `public.broadcast_requests`.
    if (!normalizedStatus) {
      if (trackingNumber || labelUrl || trackingUrl || carrier || packlinkReference) {
        const found = await findOrderForEscrow({
          orderId: orderId || null,
          packlinkReference: packlinkReference || null,
          trackingNumber,
        });
        if (!found) {
          return NextResponse.json(
            { success: false, error: 'Ordine associato alla spedizione non trovato.' },
            { status: 404 }
          );
        }

        const existingRowTrack =
          found.row.tracking_number && !/^PF-/i.test(String(found.row.tracking_number).trim())
            ? String(found.row.tracking_number).trim()
            : null;
        const effectiveTracking = trackingNumber || packlinkReference || existingRowTrack || null;
        const syncedNotes = serializeMergedBroadcastNotes(found.row.notes, {
          ...(packlinkReference ? { packlinkReference } : {}),
          ...(effectiveTracking ? { trackingNumber: effectiveTracking } : {}),
          ...(trackingUrl ? { trackingUrl } : {}),
          ...(labelUrl ? { shippingLabelUrl: labelUrl } : {}),
          ...(carrier ? { shippingCarrier: carrier } : {}),
        });

        await updateOrderRowResilient({
          table: 'broadcast_requests',
          orderId: String(found.row.id),
          payload: {
            ...(packlinkReference ? { packlink_reference: packlinkReference } : {}),
            ...(effectiveTracking ? { tracking_number: effectiveTracking } : {}),
            ...(trackingUrl ? { tracking_url: trackingUrl } : {}),
            ...(labelUrl ? { shipping_label_url: labelUrl } : {}),
            ...(carrier ? { shipping_carrier: carrier } : {}),
            notes: syncedNotes,
          },
        });

        await broadcastEscrowRealtimeEvent('request_status_change', {
          requestId: String(found.row.id),
          rfpId: String(found.row.id),
          trackingNumber: effectiveTracking,
          shippingStatus: found.row.shipping_status || 'pending',
        });

        return NextResponse.json({
          success: true,
          syncedMetadataOnly: true,
          orderId: String(found.row.id),
          event: rawEventOrStatus || 'tracking_sync',
          packlinkReference: packlinkReference || found.row.packlink_reference || null,
          trackingNumber: effectiveTracking,
          labelUrl,
        });
      }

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
      labelUrl,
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
      trackingNumber: transition.row?.tracking_number || trackingNumber || packlinkReference || null,
      trackingUrl: transition.row?.tracking_url || trackingUrl || null,
      carrier: transition.row?.shipping_carrier || carrier || null,
      blockedByDispute: Boolean(transition.blockedByDispute),
      released: Boolean(
        transition.releaseResult?.success && transition.releaseResult?.transferId
      ),
      transferId: transition.releaseResult?.transferId || null,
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
