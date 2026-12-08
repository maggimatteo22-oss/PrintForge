import { NextRequest, NextResponse } from 'next/server';
import { packlinkClient, PacklinkAddress, PacklinkParcel } from '@/lib/shipping/packlinkClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  authenticateSupabaseRequest,
  createUserScopedSupabaseClient,
  getSupabasePublicConfig,
} from '@/lib/supabase/serverAuth';
import {
  applyShippingStatusTransition,
  findOrderForEscrow,
  normalizePacklinkEventToShippingStatus,
} from '@/lib/stripe/escrowRelease';
import { extractEscrowShippingAndDisputeState, parseBroadcastNotes } from '@/lib/stripe/escrowState';
import {
  cleanText,
  SHIPPING_REQUIRED_ERROR,
  validateShippingAddress,
} from '@/lib/validation/orderValidation';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, orderId, shipmentData, shipmentReference, senderAddress, accessToken } = body;

    const authHeader = req.headers.get('authorization') || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const effectiveToken = bearerToken || cleanText(accessToken);
    const { hasUsableServiceKey } = getSupabasePublicConfig();
    const db =
      (hasUsableServiceKey
        ? supabaseAdmin
        : createUserScopedSupabaseClient(effectiveToken)) || supabaseAdmin;

    // =========================================================================
    // 1. ACTION: get_or_create_label (Production Flow with Escrow Verification)
    // =========================================================================
    if (action === 'get_or_create_label') {
      if (!orderId) {
        return NextResponse.json({ success: false, error: 'orderId obbligatorio' }, { status: 400 });
      }

      if (effectiveToken) {
        const authRes = await authenticateSupabaseRequest(req, { fallbackToken: effectiveToken });
        if (authRes.error || !authRes.user) {
          return NextResponse.json(
            { success: false, error: authRes.error || 'Sessione scaduta. Rieffettua il login.' },
            { status: authRes.status || 401 }
          );
        }
      }

      // A. Query Supabase for the order (check broadcast_requests first, then orders)
      let table = 'broadcast_requests';
      let { data: order } = await db
        .from('broadcast_requests')
        .select('*')
        .eq('id', orderId)
        .maybeSingle();

      if (!order) {
        table = 'orders';
        const res = await db
          .from('orders')
          .select('*')
          .eq('id', orderId)
          .maybeSingle();
        order = res.data;
      }

      if (!order) {
        return NextResponse.json(
          { success: false, error: 'Ordine non trovato nel database.' },
          { status: 404 }
        );
      }

      const meta = parseBroadcastNotes(order?.notes).meta || {};

      // B. Idempotency Check 1: If order already has an official label PDF URL, return immediately!
      if (order?.shipping_label_url) {
        return NextResponse.json({
          success: true,
          labelUrl: order.shipping_label_url,
          trackingNumber: order.tracking_number || order.packlink_reference,
          carrier: order.shipping_carrier || 'UPS Standard',
          reference: order.packlink_reference,
          cached: true
        });
      }

      let reference = order?.packlink_reference;

      // C. If NO packlink_reference exists yet, validate BOTH sender and recipient addresses cleanly before creating shipment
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
            name:
              order?.shipping_address?.name ||
              meta.shippingName ||
              order?.client_name,
            street:
              order?.shipping_address?.street ||
              order?.shipping_street ||
              meta.shippingStreet,
            city:
              order?.shipping_address?.city ||
              meta.shippingCity ||
              order?.client_city,
            cap:
              order?.shipping_address?.cap ||
              order?.shipping_cap ||
              meta.shippingCap,
            prov:
              order?.shipping_address?.prov ||
              order?.shipping_prov ||
              meta.shippingProv ||
              'IT',
            phone:
              order?.shipping_address?.phone ||
              meta.shippingPhone,
            country:
              order?.shipping_address?.country ||
              meta.shippingCountry ||
              'IT',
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
              error:
                recipientValidation.firstErrorMessage ||
                SHIPPING_REQUIRED_ERROR,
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
              error: 'Indirizzo email mittente o destinatario mancante per la spedizione.',
            },
            { status: 400 }
          );
        }

        // Build Maker / Sender Address
        const fromAddr: PacklinkAddress = {
          name: sender.name,
          surname: 'PrintForge Partner',
          company: 'PrintForge Network',
          street1: sender.street,
          city: sender.city,
          postal_code: sender.cap,
          country: sender.country,
          email: senderEmail,
          phone: sender.phone
        };

        // Build Client / Recipient Address
        const toAddr: PacklinkAddress = {
          name: recipient.name,
          surname: 'Ricevente',
          street1: recipient.street,
          city: recipient.city,
          postal_code: recipient.cap,
          country: recipient.country,
          email: recipientEmail,
          phone: recipient.phone
        };

        // Standard 3D print parcel specifications
        const packages: PacklinkParcel[] = [
          {
            weight: 1.0,  // 1 kg standard protective packaging
            length: 22.0, // 22 cm
            width: 22.0,  // 22 cm
            height: 16.0  // 16 cm
          }
        ];

        // Call Packlink PRO Production API to create shipment draft
        const shipmentResponse = await packlinkClient.createShipment({
          shipment_custom_reference: orderId,
          from: fromAddr,
          to: toAddr,
          packages,
          content: `Stampa 3D / Componente Tecnico #${orderId}`
        });

        reference = shipmentResponse?.reference;
        if (!reference) {
          throw new Error('Packlink PRO API did not return a valid shipment reference.');
        }

        // ACCORGIMENTO 2: Salva IMMEDIATAMENTE packlink_reference su Supabase prima del pagamento/download
        if (order) {
          await db
            .from(table)
            .update({
              packlink_reference: reference,
              shipping_carrier: 'UPS Standard'
            })
            .eq('id', orderId);
        }
      }

      // D. ACCORGIMENTO 1: Acquisto/conferma addebito su Packlink PRO
      await packlinkClient.payShipment(reference);

      // E. ACCORGIMENTO 1: Polling breve (4 tentativi a 2s di distanza) per PDF etichetta e tracking corriere
      const pollResult = await packlinkClient.pollForLabelAndTracking(reference, 4, 2000);

      // F. Salva i risultati definitivi su Supabase (PDF URL e codice di tracciamento reale)
      if (order && pollResult.labelUrl) {
        await db
          .from(table)
          .update({
            packlink_reference: reference,
            shipping_label_url: pollResult.labelUrl,
            tracking_number: pollResult.trackingNumber,
            shipping_carrier: pollResult.carrier || 'UPS Standard'
          })
          .eq('id', orderId);
      }

      return NextResponse.json({
        success: true,
        reference,
        labelUrl: pollResult.labelUrl,
        trackingNumber: pollResult.trackingNumber,
        carrier: pollResult.carrier,
        status: pollResult.status
      });
    }

    // =========================================================================
    // 1b. ACTION: confirm_shipped (Maker hands parcel to courier -> in_transit)
    //     Keeps Escrow funds held on PrintForge platform until `delivered`.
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

      const trackingNum = cleanText(body?.trackingNumber) || row.tracking_number || state.meta.trackingNumber || null;
      const carrierName = cleanText(body?.carrier) || row.shipping_carrier || state.meta.shippingCarrier || 'UPS Standard';

      const transition = await applyShippingStatusTransition({
        orderId: String(orderId).trim(),
        nextShippingStatus: 'in_transit',
        trackingNumber: trackingNum,
        carrier: carrierName,
        triggerSource: 'maker_confirm_shipped',
        appOrigin: req.headers.get('origin') || undefined,
      });

      return NextResponse.json({
        success: true,
        orderId: transition.orderId,
        shippingStatus: transition.shippingStatus,
        trackingNumber: trackingNum,
        carrier: carrierName,
        row: transition.row || null,
      });
    }

    // =========================================================================
    // 2. ACTION: get_labels
    // =========================================================================
    if (action === 'get_labels' && shipmentReference) {
      const labels = await packlinkClient.getLabels(shipmentReference);
      return NextResponse.json({ success: true, labels, labelUrl: labels[0] || null });
    }

    // =========================================================================
    // 3. ACTION: track (Syncs Packlink status & triggers release if delivered)
    // =========================================================================
    if (action === 'track' && (shipmentReference || orderId)) {
      let resolvedRef = cleanText(shipmentReference);
      if (!resolvedRef && orderId) {
        const found = await findOrderForEscrow({ orderId: String(orderId).trim() });
        resolvedRef = cleanText(found?.row?.packlink_reference);
      }
      if (!resolvedRef) {
        return NextResponse.json(
          { success: false, error: 'Riferimento Packlink non presente per questo ordine.' },
          { status: 404 }
        );
      }

      const [tracking, remoteShipment] = await Promise.all([
        packlinkClient.trackShipment(resolvedRef).catch(() => null),
        packlinkClient.getShipment(resolvedRef).catch(() => null),
      ]);

      const remoteState = normalizePacklinkEventToShippingStatus(
        remoteShipment?.state || remoteShipment?.status || ''
      );
      let transition: Awaited<ReturnType<typeof applyShippingStatusTransition>> | null = null;
      if (remoteState) {
        const remoteTracking =
          (Array.isArray(remoteShipment?.tracking_codes) && remoteShipment.tracking_codes[0]) ||
          remoteShipment?.carrier_tracking_code ||
          remoteShipment?.tracking_number ||
          null;
        transition = await applyShippingStatusTransition({
          orderId: orderId ? String(orderId).trim() : null,
          packlinkReference: resolvedRef,
          nextShippingStatus: remoteState,
          trackingNumber: remoteTracking ? String(remoteTracking) : null,
          trackingUrl: remoteShipment?.tracking_url ? String(remoteShipment.tracking_url) : null,
          carrier:
            remoteShipment?.carrier ||
            remoteShipment?.carrier_name ||
            remoteShipment?.service_name ||
            null,
          triggerSource: 'packlink_track_sync',
          appOrigin: req.headers.get('origin') || undefined,
        });
      }

      return NextResponse.json({
        success: true,
        tracking,
        shipment: remoteShipment,
        shippingStatus: transition?.shippingStatus || remoteState || null,
        blockedByDispute: Boolean(transition?.blockedByDispute),
        releaseResult: transition?.releaseResult || null,
      });
    }

    // =========================================================================
    // 4. ACTION: create_shipment
    // =========================================================================
    if (action === 'create_shipment' && shipmentData) {
      const created = await packlinkClient.createShipment(shipmentData);
      return NextResponse.json({ success: true, shipment: created });
    }

    // Default status check
    return NextResponse.json({
      success: true,
      service: 'Packlink PRO Shipping Engine',
      environment: 'production',
      endpoint: 'https://api.packlink.com/v1',
      configured: Boolean(process.env.PACKLINK_API_KEY)
    });
  } catch (error: any) {
    console.error('Packlink API Route Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Internal shipping error' },
      { status: 500 }
    );
  }
}
