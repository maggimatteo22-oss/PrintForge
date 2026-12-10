import { NextRequest, NextResponse } from 'next/server';
import {
  extractTrackingFromPacklinkShipment,
  packlinkClient,
  PacklinkAddress,
  PacklinkParcel,
  pickBestPacklinkService,
} from '@/lib/shipping/packlinkClient';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import {
  applyShippingStatusTransition,
  findOrderForEscrow,
  normalizePacklinkEventToShippingStatus,
} from '@/lib/stripe/escrowRelease';
import {
  extractEscrowShippingAndDisputeState,
  parseBroadcastNotes,
  requireVerifiedCreatorStripeAccount,
  serializeMergedBroadcastNotes,
  updateOrderRowResilient,
} from '@/lib/stripe/escrowState';
import {
  cleanText,
  SHIPPING_REQUIRED_ERROR,
  validateShippingAddress,
} from '@/lib/validation/orderValidation';

function splitPersonName(rawName: string, fallbackSurname: string): {
  name: string;
  surname: string;
} {
  const parts = cleanText(rawName).split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return {
      name: parts[0],
      surname: parts.slice(1).join(' '),
    };
  }
  return {
    name: parts[0] || fallbackSurname,
    surname: fallbackSurname,
  };
}

function cleanRealTrackingCode(value: unknown): string | null {
  const s = cleanText(value);
  if (!s) return null;
  const upper = s.toUpperCase();
  // Never accept legacy client-side mock tracking placeholders (PF-*) or status strings
  if (
    /^PF-/i.test(s) ||
    upper === 'TRACKED' ||
    upper === 'N/A' ||
    upper.includes('IN ATTESA') ||
    upper.includes('AWAITING') ||
    upper.includes('NON ANCORA')
  ) {
    return null;
  }
  return s;
}

function resolveOrderParcels(
  order: any,
  meta: Record<string, any>,
  bodyPackages?: any
): PacklinkParcel[] {
  if (Array.isArray(bodyPackages) && bodyPackages.length > 0) {
    return bodyPackages.map((p: any) => ({
      weight: Math.max(0.2, Number(p?.weight) || 1.0),
      length: Math.max(10, Math.round(Number(p?.length) || 22)),
      width: Math.max(10, Math.round(Number(p?.width) || 22)),
      height: Math.max(5, Math.round(Number(p?.height) || 16)),
    }));
  }

  const lengthCm = Number(meta.packLength || meta.packLengthCm || 0) || Math.round((Number(meta.dimX || 120) / 10) + 6);
  const widthCm = Number(meta.packWidth || meta.packWidthCm || 0) || Math.round((Number(meta.dimY || 120) / 10) + 6);
  const heightCm = Number(meta.packHeight || meta.packHeightCm || 0) || Math.round((Number(meta.dimZ || 80) / 10) + 6);
  const weightKg = Number(meta.packWeightKg || 0) || 1.0;

  return [
    {
      weight: Math.max(0.2, Math.min(30, Number(weightKg.toFixed(2)))),
      length: Math.max(12, Math.min(120, Math.round(lengthCm))),
      width: Math.max(12, Math.min(120, Math.round(widthCm))),
      height: Math.max(6, Math.min(120, Math.round(heightCm))),
    },
  ];
}

function isOrderParticipant(
  row: any,
  meta: Record<string, any>,
  user: { id: string; email: string }
): boolean {
  const callerUid = user.id.toLowerCase();
  const callerEmail = user.email.toLowerCase().trim();
  const clientUid = String(row?.client_id || meta.client_id || meta.userId || '').toLowerCase();
  const clientEmail = String(row?.client_email || meta.clientEmail || '').toLowerCase().trim();
  const makerUid = String(row?.maker_id || meta.maker_id || meta.makerUserId || '').toLowerCase();
  const makerEmail = String(meta.makerEmail || '').toLowerCase().trim();
  return Boolean(
    (clientUid && clientUid === callerUid) ||
      (makerUid && makerUid === callerUid) ||
      (clientEmail && clientEmail === callerEmail) ||
      (makerEmail && makerEmail === callerEmail)
  );
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      action,
      orderId,
      shipmentData,
      shipmentReference,
      senderAddress,
      accessToken,
      serviceId,
      packages: bodyPackages,
    } = body;

    const authHeader = req.headers.get('authorization') || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const effectiveToken = bearerToken || cleanText(accessToken);

    // =========================================================================
    // 1. ACTION: get_or_create_label (Real Packlink PRO API -> public.broadcast_requests)
    // =========================================================================
    if (action === 'get_or_create_label') {
      if (!orderId) {
        return NextResponse.json({ success: false, error: 'orderId obbligatorio.' }, { status: 400 });
      }

      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: effectiveToken,
        missingTokenMessage: 'Autenticazione richiesta per generare l\'etichetta Packlink PRO.',
      });
      if (authRes.error || !authRes.user) {
        return NextResponse.json(
          { success: false, error: authRes.error || 'Sessione scaduta. Rieffettua il login.' },
          { status: authRes.status || 401 }
        );
      }

      if (!packlinkClient.isConfigured()) {
        return NextResponse.json(
          {
            success: false,
            code: 'PACKLINK_API_KEY_MISSING',
            error:
              'Chiave API Packlink PRO (PACKLINK_API_KEY) non configurata sul server Vercel.',
          },
          { status: 503 }
        );
      }

      const found = await findOrderForEscrow({ orderId: String(orderId).trim() });
      if (!found) {
        return NextResponse.json(
          { success: false, error: 'Ordine non trovato su public.broadcast_requests.' },
          { status: 404 }
        );
      }

      const order = found.row;
      const state = extractEscrowShippingAndDisputeState(order);
      const meta = { ...state.meta };

      if (!isOrderParticipant(order, meta, authRes.user)) {
        return NextResponse.json(
          { success: false, error: 'Accesso negato su questa spedizione.' },
          { status: 403 }
        );
      }

      if (!state.isEscrowPaid) {
        return NextResponse.json(
          {
            success: false,
            code: 'ESCROW_NOT_PAID',
            error: 'In attesa del Checkout Stripe Escrow del cliente prima di creare la spedizione.',
          },
          { status: 400 }
        );
      }

      if (state.isDisputed) {
        return NextResponse.json(
          {
            success: false,
            code: 'ESCROW_DISPUTED',
            error: 'Ordine in contestazione attiva: creazione etichetta sospesa.',
          },
          { status: 409 }
        );
      }

      const stripeVerifyLabel = await requireVerifiedCreatorStripeAccount({
        makerUserId: order?.maker_id || meta?.maker_id || meta?.makerUserId || null,
        makerEmail: meta?.makerEmail || null,
        makerName: order?.maker_name || meta?.makerName || null,
        meta,
        userAccessToken: effectiveToken,
      });
      if (!stripeVerifyLabel.verified) {
        return NextResponse.json(
          {
            success: false,
            code: 'STRIPE_CONNECT_REQUIRED',
            error:
              'Completa prima la verifica su Stripe Connect per generare l\'etichetta Packlink PRO, completare la commessa e sbloccare i fondi.',
            payout_verified: stripeVerifyLabel.payoutVerified,
            payouts_enabled: stripeVerifyLabel.payoutsEnabled,
            details_submitted: stripeVerifyLabel.detailsSubmitted,
          },
          { status: 403 }
        );
      }

      const cachedLabelUrl = cleanText(order?.shipping_label_url || meta.shippingLabelUrl) || null;
      const cachedReference = cleanText(order?.packlink_reference || meta.packlinkReference) || null;
      const cachedTracking =
        cleanRealTrackingCode(order?.tracking_number) ||
        cleanRealTrackingCode(meta.trackingNumber) ||
        cleanRealTrackingCode(cachedReference);

      if (cachedLabelUrl && cachedReference) {
        return NextResponse.json({
          success: true,
          labelUrl: cachedLabelUrl,
          trackingNumber: cachedTracking,
          trackingUrl: cleanText(order?.tracking_url || meta.trackingUrl) || null,
          carrier: cleanText(order?.shipping_carrier || meta.shippingCarrier) || null,
          reference: cachedReference,
          cached: true,
        });
      }

      let reference = cachedReference || '';
      let resolvedCarrier = cleanText(order?.shipping_carrier || meta.shippingCarrier) || '';

      // Create genuine shipment draft on Packlink PRO if none exists yet
      if (!reference) {
        const senderValidation = validateShippingAddress(
          {
            name: senderAddress?.makerName || order?.maker_name || meta.makerName,
            street: senderAddress?.street || meta.makerAddressStreet,
            city: senderAddress?.city || meta.makerAddressCity,
            cap: senderAddress?.cap || senderAddress?.postal_code || meta.makerAddressCap,
            prov: senderAddress?.prov || meta.makerAddressProv || 'IT',
            phone: senderAddress?.phone || meta.makerAddressPhone,
            country: senderAddress?.country || 'IT',
          },
          {
            name: 'creatorAddrMakerName',
            street: 'creatorAddrStreet',
            city: 'creatorAddrCity',
            cap: 'creatorAddrCap',
            prov: 'creatorAddrProv',
            phone: 'creatorAddrPhone',
          }
        );

        if (!senderValidation.valid || !senderValidation.value) {
          return NextResponse.json(
            {
              success: false,
              code: 'sender_address_incomplete',
              error:
                senderValidation.firstErrorMessage ||
                'Compila prima i dati completi dell\'indirizzo mittente (officina, via, CAP, città, provincia, telefono).',
              fieldErrors: senderValidation.errors,
            },
            { status: 400 }
          );
        }

        const recipientValidation = validateShippingAddress(
          {
            name: meta.shippingName || order?.client_name,
            street: order?.shipping_street || meta.shippingStreet,
            city: meta.shippingCity || order?.client_city,
            cap: order?.shipping_cap || meta.shippingCap,
            prov: order?.shipping_prov || meta.shippingProv || 'IT',
            phone: meta.shippingPhone,
            country: meta.shippingCountry || 'IT',
          },
          {
            name: 'checkoutShipName',
            street: 'checkoutShipStreet',
            city: 'checkoutShipCity',
            cap: 'checkoutShipCap',
            prov: 'checkoutShipProv',
            phone: 'checkoutShipPhone',
          }
        );

        if (!recipientValidation.valid || !recipientValidation.value) {
          return NextResponse.json(
            {
              success: false,
              code: 'recipient_address_incomplete',
              error: recipientValidation.firstErrorMessage || SHIPPING_REQUIRED_ERROR,
              fieldErrors: recipientValidation.errors,
            },
            { status: 400 }
          );
        }

        const sender = senderValidation.value;
        const recipient = recipientValidation.value;
        const senderEmail = cleanText(senderAddress?.email || meta.makerEmail || '');
        const recipientEmail = cleanText(order?.client_email || meta.clientEmail || '');
        if (!senderEmail || !recipientEmail) {
          return NextResponse.json(
            {
              success: false,
              code: 'shipping_email_missing',
              error: 'Indirizzo email mittente o destinatario mancante per la spedizione Packlink.',
            },
            { status: 400 }
          );
        }

        const fromPerson = splitPersonName(sender.name, 'Workshop');
        const toPerson = splitPersonName(recipient.name, 'Cliente');

        const fromAddr: PacklinkAddress = {
          name: fromPerson.name,
          surname: fromPerson.surname,
          company: sender.name,
          street1: sender.street,
          city: sender.city,
          postal_code: sender.cap,
          country: sender.country,
          email: senderEmail,
          phone: sender.phone,
        };

        const toAddr: PacklinkAddress = {
          name: toPerson.name,
          surname: toPerson.surname,
          street1: recipient.street,
          city: recipient.city,
          postal_code: recipient.cap,
          country: recipient.country,
          email: recipientEmail,
          phone: recipient.phone,
        };

        const packages = resolveOrderParcels(order, meta, bodyPackages);

        // Resolve real service_id from Packlink PRO `/v1/services`
        let chosenServiceId: string | number | undefined =
          cleanText(serviceId || meta.packlinkServiceId) || undefined;
        if (!chosenServiceId) {
          const servicesResp = await packlinkClient.getServices(
            fromAddr.country,
            fromAddr.postal_code,
            toAddr.country,
            toAddr.postal_code,
            packages
          );
          const picked = pickBestPacklinkService(servicesResp, resolvedCarrier || null);
          if (!picked) {
            return NextResponse.json(
              {
                success: false,
                code: 'PACKLINK_NO_SERVICES',
                error:
                  'Nessun servizio corriere Packlink PRO disponibile per questa tratta/dimensione pacco.',
              },
              { status: 422 }
            );
          }
          chosenServiceId = picked.serviceId;
          resolvedCarrier = picked.carrierName;
        }

        const shipmentResponse = await packlinkClient.createShipment({
          ...(chosenServiceId ? { service_id: chosenServiceId } : {}),
          shipment_custom_reference: String(orderId).trim(),
          from: fromAddr,
          to: toAddr,
          packages,
          content: `Stampa 3D / Componente Tecnico #${orderId}`,
        });

        reference = cleanText(shipmentResponse?.reference);
        if (!reference) {
          throw new Error('Packlink PRO API non ha restituito una reference di spedizione valida.');
        }

        const immediateExtract = extractTrackingFromPacklinkShipment(shipmentResponse);
        const immediateTracking =
          cleanRealTrackingCode(immediateExtract.trackingNumber) || cleanRealTrackingCode(reference);
        resolvedCarrier = cleanText(immediateExtract.carrier || resolvedCarrier) || '';

        const immediateNotes = serializeMergedBroadcastNotes(order.notes, {
          packlinkReference: reference,
          ...(chosenServiceId ? { packlinkServiceId: chosenServiceId } : {}),
          ...(immediateTracking ? { trackingNumber: immediateTracking } : {}),
          ...(immediateExtract.trackingUrl ? { trackingUrl: immediateExtract.trackingUrl } : {}),
          ...(resolvedCarrier ? { shippingCarrier: resolvedCarrier } : {}),
        });

        await updateOrderRowResilient({
          table: 'broadcast_requests',
          orderId: String(orderId).trim(),
          payload: {
            packlink_reference: reference,
            ...(immediateTracking ? { tracking_number: immediateTracking } : {}),
            ...(immediateExtract.trackingUrl ? { tracking_url: immediateExtract.trackingUrl } : {}),
            ...(resolvedCarrier ? { shipping_carrier: resolvedCarrier } : {}),
            notes: immediateNotes,
          },
        });
      }

      // Pay / Confirm shipment on Packlink PRO wallet and poll for courier tracking & PDF label
      await packlinkClient.payShipment(reference);
      const pollResult = await packlinkClient.pollForLabelAndTracking(reference, 4, 2000);

      const finalTracking =
        cleanRealTrackingCode(pollResult.trackingNumber) || cleanRealTrackingCode(reference);
      const finalCarrier = cleanText(pollResult.carrier || resolvedCarrier) || null;
      const finalTrackingUrl = cleanText(pollResult.trackingUrl) || null;
      const finalLabelUrl = cleanText(pollResult.labelUrl) || null;

      // Refresh notes from latest DB row so nothing races or drops
      const latestFound = await findOrderForEscrow({ orderId: String(orderId).trim() });
      const latestNotesRaw = latestFound?.row?.notes ?? order.notes;
      const syncedNotes = serializeMergedBroadcastNotes(latestNotesRaw, {
        packlinkReference: reference,
        ...(finalTracking ? { trackingNumber: finalTracking } : {}),
        ...(finalTrackingUrl ? { trackingUrl: finalTrackingUrl } : {}),
        ...(finalLabelUrl ? { shippingLabelUrl: finalLabelUrl } : {}),
        ...(finalCarrier ? { shippingCarrier: finalCarrier } : {}),
      });

      const { data: updatedRow, error: persistErr } = await updateOrderRowResilient({
        table: 'broadcast_requests',
        orderId: String(orderId).trim(),
        payload: {
          packlink_reference: reference,
          ...(finalTracking ? { tracking_number: finalTracking } : {}),
          ...(finalTrackingUrl ? { tracking_url: finalTrackingUrl } : {}),
          ...(finalLabelUrl ? { shipping_label_url: finalLabelUrl } : {}),
          ...(finalCarrier ? { shipping_carrier: finalCarrier } : {}),
          notes: syncedNotes,
        },
      });

      if (persistErr) {
        console.warn('[Packlink POST] Warning saving tracking to broadcast_requests:', persistErr);
      }

      return NextResponse.json({
        success: true,
        reference,
        labelUrl: finalLabelUrl,
        trackingNumber: finalTracking,
        trackingUrl: finalTrackingUrl,
        carrier: finalCarrier,
        status: pollResult.status,
        row: updatedRow || null,
      });
    }

    // =========================================================================
    // 1b. ACTION: confirm_shipped (Maker hands parcel to courier -> in_transit)
    // =========================================================================
    if (action === 'confirm_shipped' && orderId) {
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: effectiveToken,
        missingTokenMessage: 'Autenticazione Creator richiesta per confermare la spedizione.',
      });
      if (authRes.error || !authRes.user) {
        return NextResponse.json(
          { success: false, error: authRes.error || 'Non autorizzato.' },
          { status: authRes.status || 401 }
        );
      }

      const found = await findOrderForEscrow({ orderId: String(orderId).trim() });
      if (!found) {
        return NextResponse.json(
          { success: false, error: 'Ordine non trovato nel database.' },
          { status: 404 }
        );
      }

      const row = found.row;
      const state = extractEscrowShippingAndDisputeState(row);
      const callerUid = authRes.user.id.toLowerCase();
      const callerEmail = authRes.user.email.toLowerCase().trim();
      const makerUid = String(row.maker_id || state.meta.maker_id || state.meta.makerUserId || '').toLowerCase();
      const makerEmail = String(state.meta.makerEmail || '').toLowerCase().trim();

      if (callerUid !== makerUid && callerEmail !== makerEmail) {
        return NextResponse.json(
          { success: false, error: 'Solo il Maker assegnato può confermare la consegna al corriere.' },
          { status: 403 }
        );
      }

      if (!state.isEscrowPaid) {
        return NextResponse.json(
          { success: false, error: 'In attesa del pagamento Checkout Stripe Escrow prima della spedizione.' },
          { status: 400 }
        );
      }

      if (state.isDisputed) {
        return NextResponse.json(
          { success: false, code: 'ESCROW_DISPUTED', error: 'Ordine in contestazione attiva.' },
          { status: 409 }
        );
      }

      const stripeVerifyShip = await requireVerifiedCreatorStripeAccount({
        makerUserId: row.maker_id || state.meta.maker_id || state.meta.makerUserId || authRes.user.id,
        makerEmail: state.meta.makerEmail || authRes.user.email,
        makerName: row.maker_name || state.meta.makerName || null,
        meta: state.meta,
        userAccessToken: effectiveToken,
      });
      if (!stripeVerifyShip.verified) {
        return NextResponse.json(
          {
            success: false,
            code: 'STRIPE_CONNECT_REQUIRED',
            error:
              'Operazione bloccata: completa prima il collegamento e la verifica su Stripe Connect per poter spedire, completare l\'ordine al 100% e ricevere il payout.',
            payout_verified: stripeVerifyShip.payoutVerified,
            payouts_enabled: stripeVerifyShip.payoutsEnabled,
            details_submitted: stripeVerifyShip.detailsSubmitted,
          },
          { status: 403 }
        );
      }

      let trackingNum =
        cleanRealTrackingCode(row.tracking_number) ||
        cleanRealTrackingCode(state.meta.trackingNumber) ||
        cleanRealTrackingCode(body?.trackingNumber) ||
        null;
      let trackingUrl = cleanText(row.tracking_url || state.meta.trackingUrl) || null;
      let carrierName =
        cleanText(row.shipping_carrier || state.meta.shippingCarrier || body?.carrier) || null;
      const packRef = cleanText(row.packlink_reference || state.meta.packlinkReference) || null;

      // Sync authoritative tracking details from live Packlink PRO shipment if present
      if (packRef && packlinkClient.isConfigured()) {
        const liveShip = await packlinkClient.getShipment(packRef).catch(() => null);
        if (liveShip) {
          const ext = extractTrackingFromPacklinkShipment(liveShip);
          if (cleanRealTrackingCode(ext.trackingNumber)) trackingNum = cleanRealTrackingCode(ext.trackingNumber);
          if (ext.trackingUrl) trackingUrl = ext.trackingUrl;
          if (ext.carrier) carrierName = ext.carrier;
        }
        if (!trackingNum) trackingNum = packRef;
      }

      const transition = await applyShippingStatusTransition({
        orderId: String(orderId).trim(),
        packlinkReference: packRef,
        nextShippingStatus: 'in_transit',
        trackingNumber: trackingNum,
        trackingUrl,
        carrier: carrierName,
        triggerSource: 'maker_confirm_shipped',
        appOrigin: req.headers.get('origin') || undefined,
      });

      return NextResponse.json({
        success: true,
        orderId: transition.orderId,
        shippingStatus: transition.shippingStatus,
        trackingNumber: trackingNum,
        trackingUrl,
        carrier: carrierName,
        row: transition.row || null,
      });
    }

    // =========================================================================
    // 2. ACTION: get_labels
    // =========================================================================
    if (action === 'get_labels' && shipmentReference) {
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: effectiveToken,
        missingTokenMessage: 'Autenticazione richiesta per scaricare l\'etichetta Packlink.',
      });
      if (authRes.error || !authRes.user) {
        return NextResponse.json(
          { success: false, error: authRes.error || 'Non autorizzato.' },
          { status: authRes.status || 401 }
        );
      }
      if (!packlinkClient.isConfigured()) {
        return NextResponse.json(
          { success: false, error: 'PACKLINK_API_KEY non configurata.' },
          { status: 503 }
        );
      }
      const labels = await packlinkClient.getLabels(String(shipmentReference).trim());
      return NextResponse.json({ success: true, labels, labelUrl: labels[0] || null });
    }

    // =========================================================================
    // 3. ACTION: track (Real Packlink API sync -> broadcast_requests + auto-release on delivered)
    // =========================================================================
    if (action === 'track' && (shipmentReference || orderId)) {
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: effectiveToken,
        missingTokenMessage: 'Autenticazione richiesta per aggiornare il tracking Packlink.',
      });
      if (authRes.error || !authRes.user) {
        return NextResponse.json(
          { success: false, error: authRes.error || 'Non autorizzato.' },
          { status: authRes.status || 401 }
        );
      }

      if (!packlinkClient.isConfigured()) {
        return NextResponse.json(
          {
            success: false,
            code: 'PACKLINK_API_KEY_MISSING',
            error: 'Chiave API Packlink PRO (PACKLINK_API_KEY) non configurata.',
          },
          { status: 503 }
        );
      }

      const found = await findOrderForEscrow({
        orderId: orderId ? String(orderId).trim() : null,
        packlinkReference: shipmentReference ? String(shipmentReference).trim() : null,
      });

      if (found) {
        const metaCheck = parseBroadcastNotes(found.row.notes).meta || {};
        if (!isOrderParticipant(found.row, metaCheck, authRes.user)) {
          return NextResponse.json(
            { success: false, error: 'Accesso negato su questa spedizione.' },
            { status: 403 }
          );
        }
      }

      const resolvedRef =
        cleanText(shipmentReference) ||
        cleanText(found?.row?.packlink_reference) ||
        cleanText(parseBroadcastNotes(found?.row?.notes).meta?.packlinkReference);

      if (!resolvedRef) {
        return NextResponse.json(
          { success: false, error: 'Spedizione Packlink non ancora generata per questo ordine.' },
          { status: 404 }
        );
      }

      const [tracking, remoteShipment, remoteLabels] = await Promise.all([
        packlinkClient.trackShipment(resolvedRef).catch(() => null),
        packlinkClient.getShipment(resolvedRef).catch(() => null),
        !found?.row?.shipping_label_url
          ? packlinkClient.getLabels(resolvedRef).catch(() => [])
          : Promise.resolve([] as string[]),
      ]);

      const ext = extractTrackingFromPacklinkShipment(remoteShipment);
      const trackHistoryArr: any[] = Array.isArray((tracking as any)?.history)
        ? (tracking as any).history
        : Array.isArray(tracking)
        ? (tracking as any[])
        : [];
      const latestHistoryEvent =
        trackHistoryArr.length > 0
          ? trackHistoryArr[trackHistoryArr.length - 1]?.description ||
            trackHistoryArr[trackHistoryArr.length - 1]?.status ||
            trackHistoryArr[0]?.status ||
            ''
          : '';

      const remoteState =
        normalizePacklinkEventToShippingStatus(ext.status) ||
        normalizePacklinkEventToShippingStatus(latestHistoryEvent);

      const resolvedTracking = cleanRealTrackingCode(ext.trackingNumber) || resolvedRef;
      const resolvedLabelUrl = cleanText(remoteLabels[0] || found?.row?.shipping_label_url) || null;
      const resolvedCarrier = ext.carrier || cleanText(found?.row?.shipping_carrier) || null;
      const resolvedTrackingUrl = ext.trackingUrl || cleanText(found?.row?.tracking_url) || null;

      let transition: Awaited<ReturnType<typeof applyShippingStatusTransition>> | null = null;
      if (remoteState) {
        transition = await applyShippingStatusTransition({
          orderId: found?.row?.id ? String(found.row.id) : (orderId ? String(orderId).trim() : null),
          packlinkReference: resolvedRef,
          nextShippingStatus: remoteState,
          trackingNumber: resolvedTracking,
          trackingUrl: resolvedTrackingUrl,
          labelUrl: resolvedLabelUrl,
          carrier: resolvedCarrier,
          triggerSource: 'packlink_track_sync',
          appOrigin: req.headers.get('origin') || undefined,
        });
      } else if (found?.row?.id) {
        const syncedNotes = serializeMergedBroadcastNotes(found.row.notes, {
          packlinkReference: resolvedRef,
          trackingNumber: resolvedTracking,
          ...(resolvedTrackingUrl ? { trackingUrl: resolvedTrackingUrl } : {}),
          ...(resolvedLabelUrl ? { shippingLabelUrl: resolvedLabelUrl } : {}),
          ...(resolvedCarrier ? { shippingCarrier: resolvedCarrier } : {}),
        });
        await updateOrderRowResilient({
          table: 'broadcast_requests',
          orderId: String(found.row.id),
          payload: {
            packlink_reference: resolvedRef,
            tracking_number: resolvedTracking,
            ...(resolvedTrackingUrl ? { tracking_url: resolvedTrackingUrl } : {}),
            ...(resolvedLabelUrl ? { shipping_label_url: resolvedLabelUrl } : {}),
            ...(resolvedCarrier ? { shipping_carrier: resolvedCarrier } : {}),
            notes: syncedNotes,
          },
        });
      }

      return NextResponse.json({
        success: true,
        reference: resolvedRef,
        tracking,
        shipment: remoteShipment,
        trackingNumber: resolvedTracking,
        trackingUrl: resolvedTrackingUrl,
        labelUrl: resolvedLabelUrl,
        carrier: resolvedCarrier,
        shippingStatus: transition?.shippingStatus || remoteState || found?.row?.shipping_status || 'pending',
        blockedByDispute: Boolean(transition?.blockedByDispute),
        releaseResult: transition?.releaseResult || null,
        row: transition?.row || null,
      });
    }

    // =========================================================================
    // 4. ACTION: create_shipment
    // =========================================================================
    if (action === 'create_shipment' && shipmentData) {
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: effectiveToken,
        missingTokenMessage: 'Autenticazione richiesta per creare una spedizione Packlink.',
      });
      if (authRes.error || !authRes.user) {
        return NextResponse.json(
          { success: false, error: authRes.error || 'Non autorizzato.' },
          { status: authRes.status || 401 }
        );
      }

      if (!packlinkClient.isConfigured()) {
        return NextResponse.json(
          { success: false, error: 'PACKLINK_API_KEY non configurata.' },
          { status: 503 }
        );
      }

      const payloadToCreate = { ...shipmentData };
      if (!payloadToCreate.service_id && payloadToCreate.from && payloadToCreate.to) {
        const servicesResp = await packlinkClient.getServices(
          payloadToCreate.from.country || 'IT',
          payloadToCreate.from.postal_code,
          payloadToCreate.to.country || 'IT',
          payloadToCreate.to.postal_code,
          payloadToCreate.packages || [{ weight: 1, width: 22, height: 16, length: 22 }]
        );
        const picked = pickBestPacklinkService(servicesResp, null);
        if (picked) {
          payloadToCreate.service_id = picked.serviceId;
        }
      }

      const created = await packlinkClient.createShipment(payloadToCreate);
      const ref = cleanText(created?.reference);
      const targetOrder = cleanText(orderId || payloadToCreate.shipment_custom_reference);
      if (targetOrder && ref) {
        const ext = extractTrackingFromPacklinkShipment(created);
        const trackingCode = cleanRealTrackingCode(ext.trackingNumber) || ref;
        const found = await findOrderForEscrow({ orderId: targetOrder });
        const syncedNotes = serializeMergedBroadcastNotes(found?.row?.notes, {
          packlinkReference: ref,
          trackingNumber: trackingCode,
          ...(ext.trackingUrl ? { trackingUrl: ext.trackingUrl } : {}),
          ...(ext.carrier ? { shippingCarrier: ext.carrier } : {}),
        });
        await updateOrderRowResilient({
          table: 'broadcast_requests',
          orderId: targetOrder,
          payload: {
            packlink_reference: ref,
            tracking_number: trackingCode,
            ...(ext.trackingUrl ? { tracking_url: ext.trackingUrl } : {}),
            ...(ext.carrier ? { shipping_carrier: ext.carrier } : {}),
            notes: syncedNotes,
          },
        });
      }
      return NextResponse.json({ success: true, shipment: created });
    }

    // Default status check
    return NextResponse.json({
      success: true,
      service: 'Packlink PRO Shipping Engine',
      environment: 'production',
      endpoint: 'https://api.packlink.com/v1',
      configured: packlinkClient.isConfigured(),
    });
  } catch (error: any) {
    console.error('Packlink API Route Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Internal shipping error' },
      { status: 500 }
    );
  }
}
