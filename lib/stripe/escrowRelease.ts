import { stripe } from '@/lib/stripe/stripeClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  extractTrackingFromPacklinkShipment,
  packlinkClient,
} from '@/lib/shipping/packlinkClient';
import {
  broadcastEscrowRealtimeEvent,
  buildOrderTransferGroup,
  CanonicalShippingStatus,
  computeEscrowFinancialSplit,
  extractEscrowShippingAndDisputeState,
  findMakerStripeAccount,
  isValidEmail,
  isValidLiveStripeAccountId,
  parseBroadcastNotes,
  parseMoney,
  persistCreatorStripeConnectState,
  serializeMergedBroadcastNotes,
  updateOrderRowResilient,
} from '@/lib/stripe/escrowState';
import { retrieveConnectedAccountUnified } from '@/lib/stripe/accountsV2';

export interface ReleaseEscrowResult {
  success: boolean;
  status: number;
  code?: string;
  error?: string;
  orderId?: string;
  alreadyTransferred?: boolean;
  transferId?: string;
  releasedAt?: string | null;
  destination?: string;
  makerPayoutAmount?: number;
  amountReleasedCents?: number;
  platformFeeCents?: number;
  feePercent?: number;
  shippingStatus?: CanonicalShippingStatus;
  transferGroup?: string;
  payout_verified?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  requirements_due?: string[];
}

export async function findOrderForEscrow(params: {
  orderId?: string | null;
  packlinkReference?: string | null;
  trackingNumber?: string | null;
}): Promise<{ table: 'broadcast_requests'; row: any } | null> {
  const cleanOrderId = String(params.orderId || '').trim();
  const cleanPackRef = String(params.packlinkReference || '').trim();
  const cleanTracking = String(params.trackingNumber || '').trim();

  if (cleanOrderId) {
    const { data: brRow } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('id', cleanOrderId)
      .maybeSingle();
    if (brRow) return { table: 'broadcast_requests', row: brRow };

    const { data: brByReqId } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('request_id', cleanOrderId)
      .maybeSingle();
    if (brByReqId) return { table: 'broadcast_requests', row: brByReqId };
  }

  if (cleanPackRef) {
    const { data: brByRef } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('packlink_reference', cleanPackRef)
      .maybeSingle();
    if (brByRef) return { table: 'broadcast_requests', row: brByRef };
  }

  if (cleanTracking && !/^PF-UPS-\d+$/i.test(cleanTracking)) {
    const { data: brByTrack } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('tracking_number', cleanTracking)
      .maybeSingle();
    if (brByTrack) return { table: 'broadcast_requests', row: brByTrack };
  }

  // Fallback scan in `notes` JSON metadata inside `broadcast_requests` if indexed columns weren't yet populated
  if (cleanPackRef || (cleanTracking && !/^PF-UPS-\d+$/i.test(cleanTracking))) {
    const { data: candidates } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(120);

    if (Array.isArray(candidates)) {
      for (const cand of candidates) {
        const idStr = String(cand?.id || '');
        if (idStr.startsWith('USER-PROFILE-') || idStr.startsWith('REV-') || idStr.startsWith('WORK-')) {
          continue;
        }
        const meta = parseBroadcastNotes(cand?.notes).meta || {};
        if (
          (cleanPackRef && String(meta.packlinkReference || '').trim() === cleanPackRef) ||
          (cleanTracking && String(meta.trackingNumber || '').trim() === cleanTracking)
        ) {
          return { table: 'broadcast_requests', row: cand };
        }
      }
    }
  }

  return null;
}

export function normalizePacklinkEventToShippingStatus(
  rawEventOrStatus: unknown
): CanonicalShippingStatus | null {
  const s = String(rawEventOrStatus || '').toUpperCase().trim();
  if (!s) return null;
  if (
    s.includes('DELIVERED') ||
    s.includes('CONSEGNAT') ||
    s === 'SHIPMENT.CARRIER.DELIVERED' ||
    s === 'SHIPMENT.DELIVERED'
  ) {
    return 'delivered';
  }
  if (
    s.includes('OUT_FOR_DELIVERY') ||
    s.includes('IN CONSEGNA') ||
    s === 'SHIPMENT.CARRIER.OUT_FOR_DELIVERY'
  ) {
    return 'out_for_delivery';
  }
  if (
    s.includes('IN_TRANSIT') ||
    s.includes('TRANSIT') ||
    s.includes('PICKED_UP') ||
    s.includes('PICKED') ||
    s.includes('SHIPPED') ||
    s.includes('DISPATCHED') ||
    s.includes('DROPPED') ||
    s.includes('DROP_OFF') ||
    s.includes('COLLECTION_COMPLETED') ||
    s.includes('ACCEPTED_BY_CARRIER') ||
    s === 'SHIPMENT.CARRIER.IN_TRANSIT' ||
    s === 'SHIPMENT.CARRIER.PICKED_UP'
  ) {
    return 'in_transit';
  }
  if (s.includes('DISPUT') || s.includes('CONTESTAZION')) {
    return 'disputed';
  }
  return null;
}

const SHIPPING_STATUS_RANK: Record<CanonicalShippingStatus, number> = {
  pending: 0,
  in_transit: 1,
  out_for_delivery: 2,
  delivered: 3,
  disputed: 99,
};

/**
 * Core server-side Separate Charges & Transfers release gate.
 * Strictly enforces:
 * 1. Idempotency: if `stripe_transfer_id` is already recorded, never creates a second transfer.
 * 2. Dispute Lock: if order `status` or `shipping_status` is `'disputed'` (or `isDisputed`), blocks release.
 * 3. Paid Custody: requires confirmed `escrow_paid === true` and settled Stripe `PaymentIntent`.
 * 4. Delivery Lock: requires `shipping_status === 'delivered'` before calling `stripe.transfers.create`.
 * 5. Connected Account KYC: requires `payoutVerified && payoutsEnabled && transfersActive`.
 */
export async function releaseEscrowOnDelivery(params: {
  orderId?: string | null;
  packlinkReference?: string | null;
  triggerSource: string;
  expectedMakerStripeAccountId?: string | null;
  overrideGrossAmountCents?: number | null;
  verifyCarrierDeliveryWithPacklink?: boolean;
  appOrigin?: string | null;
}): Promise<ReleaseEscrowResult> {
  const found = await findOrderForEscrow({
    orderId: params.orderId,
    packlinkReference: params.packlinkReference,
  });

  if (!found) {
    return {
      success: false,
      status: 404,
      code: 'ORDER_NOT_FOUND',
      error: 'Ordine Escrow non trovato su Supabase.',
    };
  }

  const { table } = found;
  let row = found.row;
  const orderId = String(row.id);

  // Re-extract initial state
  let state = extractEscrowShippingAndDisputeState(row);
  const meta = { ...state.meta };

  // Optional Packlink API live verification if requested and shipping_status is not yet marked delivered
  if (
    state.shippingStatus !== 'delivered' &&
    !state.isDisputed &&
    params.verifyCarrierDeliveryWithPacklink &&
    row.packlink_reference &&
    process.env.PACKLINK_API_KEY
  ) {
    try {
      const refStr = String(row.packlink_reference).trim();
      const [remoteShipment, remoteTrack] = await Promise.all([
        packlinkClient.getShipment(refStr).catch(() => null),
        packlinkClient.trackShipment(refStr).catch(() => null),
      ]);
      const ext = extractTrackingFromPacklinkShipment(remoteShipment);
      const histArr: any[] = Array.isArray((remoteTrack as any)?.history)
        ? (remoteTrack as any).history
        : Array.isArray(remoteTrack)
        ? (remoteTrack as any[])
        : [];
      const lastHistStatus =
        histArr.length > 0
          ? histArr[histArr.length - 1]?.description ||
            histArr[histArr.length - 1]?.status ||
            histArr[0]?.status ||
            ''
          : '';
      const remoteNormalized =
        normalizePacklinkEventToShippingStatus(ext.status) ||
        normalizePacklinkEventToShippingStatus(lastHistStatus);
      if (remoteNormalized === 'delivered') {
        const nowIso = new Date().toISOString();
        const syncedNotes = serializeMergedBroadcastNotes(row.notes, {
          shippingStatus: 'delivered',
          isDelivered: true,
          deliveredAt: nowIso,
          ...(ext.trackingNumber ? { trackingNumber: ext.trackingNumber } : {}),
          ...(ext.trackingUrl ? { trackingUrl: ext.trackingUrl } : {}),
          ...(ext.carrier ? { shippingCarrier: ext.carrier } : {}),
        });
        const { data: refreshed } = await updateOrderRowResilient({
          table,
          orderId,
          payload: {
            shipping_status: 'delivered',
            ...(ext.trackingNumber ? { tracking_number: ext.trackingNumber } : {}),
            ...(ext.trackingUrl ? { tracking_url: ext.trackingUrl } : {}),
            ...(ext.carrier ? { shipping_carrier: ext.carrier } : {}),
            notes: syncedNotes,
          },
        });
        if (refreshed) {
          row = refreshed;
          state = extractEscrowShippingAndDisputeState(row);
        }
      }
    } catch (packErr: any) {
      console.warn('[Escrow Release] Live Packlink check skipped:', packErr?.message || packErr);
    }
  }

  // 1. TOTAL IDEMPOTENCY CHECK against double transfers
  if (state.stripeTransferId) {
    const existingPayoutEur =
      Number(row.maker_payout_amount) > 0
        ? Number(row.maker_payout_amount)
        : Number(meta.makerPayoutAmount) > 0
        ? Number(meta.makerPayoutAmount)
        : undefined;
    return {
      success: true,
      status: 200,
      alreadyTransferred: true,
      orderId,
      transferId: state.stripeTransferId,
      releasedAt: state.releasedAt,
      destination: meta.makerStripeAccountId || undefined,
      makerPayoutAmount: existingPayoutEur,
      amountReleasedCents: existingPayoutEur ? Math.round(existingPayoutEur * 100) : undefined,
      shippingStatus: state.shippingStatus,
      transferGroup: state.transferGroup || buildOrderTransferGroup(orderId),
      payout_verified: true,
      payouts_enabled: true,
    };
  }

  // 2. DISPUTE LOCK: block automatic or manual release while disputed
  if (state.isDisputed) {
    console.warn(`[Escrow Release Blocked] Ordine ${orderId} in contestazione (disputed).`);
    return {
      success: false,
      status: 409,
      code: 'ESCROW_DISPUTED',
      orderId,
      shippingStatus: 'disputed',
      error:
        'Rilascio Escrow bloccato: ordine in contestazione aperta (disputed). Nessun trasferimento può avvenire finché la disputa non viene risolta.',
    };
  }

  // 3. ESCROW PAYMENT CONFIRMATION CHECK
  if (!state.isEscrowPaid) {
    return {
      success: false,
      status: 409,
      code: 'ESCROW_NOT_PAID',
      orderId,
      shippingStatus: state.shippingStatus,
      error: 'Rilascio Escrow bloccato: il pagamento Escrow del cliente non risulta confermato.',
    };
  }

  // 4. CERTIFIED DELIVERY CHECK (`shipping_status === 'delivered'`)
  if (state.shippingStatus !== 'delivered') {
    return {
      success: false,
      status: 409,
      code: 'NOT_DELIVERED_YET',
      orderId,
      shippingStatus: state.shippingStatus,
      error: `Rilascio Escrow bloccato: la spedizione non è ancora nello stato delivered (stato attuale: ${state.shippingStatus}).`,
    };
  }

  // 5. RESOLVE STRIPE PAYMENT INTENT & VERIFY ON STRIPE
  let paymentIntentId = state.stripePaymentIntentId;
  if (!paymentIntentId && typeof meta.stripeCheckoutSessionId === 'string' && meta.stripeCheckoutSessionId.trim()) {
    try {
      const session = await stripe.checkout.sessions.retrieve(meta.stripeCheckoutSessionId.trim());
      paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id || null;
    } catch {}
  }

  if (!paymentIntentId || !paymentIntentId.startsWith('pi_')) {
    return {
      success: false,
      status: 409,
      code: 'MISSING_PAYMENT_INTENT',
      orderId,
      shippingStatus: state.shippingStatus,
      error: 'Impossibile rilasciare i fondi: stripe_payment_intent_id non trovato sull\'ordine.',
    };
  }

  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge'],
  });

  if (paymentIntent.status !== 'succeeded') {
    return {
      success: false,
      status: 409,
      code: 'PAYMENT_INTENT_NOT_SETTLED',
      orderId,
      shippingStatus: state.shippingStatus,
      error: `Pagamento Stripe non ancora incassato definitivamente (status=${paymentIntent.status}).`,
    };
  }

  const latestChargeObj =
    typeof paymentIntent.latest_charge === 'object' && paymentIntent.latest_charge
      ? paymentIntent.latest_charge
      : null;

  if (latestChargeObj?.refunded || (latestChargeObj?.amount_refunded || 0) >= (latestChargeObj?.amount || 1)) {
    return {
      success: false,
      status: 409,
      code: 'CHARGE_REFUNDED',
      orderId,
      error: 'Rilascio bloccato: il pagamento risulta rimborsato su Stripe.',
    };
  }

  if (latestChargeObj?.disputed) {
    const disputedAtIso = new Date().toISOString();
    await updateOrderRowResilient({
      table,
      orderId,
      payload: {
        status: 'disputed',
        shipping_status: 'disputed',
        disputed_at: disputedAtIso,
        dispute_reason: 'Stripe charge dispute active',
        ...(table === 'broadcast_requests'
          ? {
              notes: serializeMergedBroadcastNotes(row.notes, {
                isDisputed: true,
                shippingStatus: 'disputed',
                paymentStatus: 'disputed',
                disputedAt: disputedAtIso,
                disputeReason: 'Stripe charge dispute active',
              }),
            }
          : {}),
      },
    });
    return {
      success: false,
      status: 409,
      code: 'ESCROW_DISPUTED',
      orderId,
      shippingStatus: 'disputed',
      error: 'Rilascio Escrow bloccato: contestazione attiva su Stripe Charge.',
    };
  }

  const sourceChargeId =
    typeof paymentIntent.latest_charge === 'string'
      ? paymentIntent.latest_charge
      : latestChargeObj?.id || null;

  const transferGroup =
    paymentIntent.transfer_group ||
    state.transferGroup ||
    buildOrderTransferGroup(orderId);

  // 6. RESOLVE & VERIFY MAKER STRIPE CONNECT ACCOUNT
  let resolvedMakerUserId =
    (typeof row.maker_id === 'string' && row.maker_id.trim()) ||
    (typeof meta.maker_id === 'string' && meta.maker_id.trim()) ||
    (typeof meta.makerUserId === 'string' && meta.makerUserId.trim()) ||
    '';
  let resolvedMakerEmail =
    (isValidEmail(row.maker?.email) && String(row.maker.email).toLowerCase().trim()) ||
    (isValidEmail(meta.makerEmail) && String(meta.makerEmail).toLowerCase().trim()) ||
    '';
  let resolvedMakerName =
    row.maker_name || row.maker?.full_name || meta.makerName || 'Maker Certificato PrintForge';

  if (
    params.expectedMakerStripeAccountId &&
    !isValidLiveStripeAccountId(params.expectedMakerStripeAccountId)
  ) {
    return {
      success: false,
      status: 403,
      code: 'INVALID_STRIPE_ACCOUNT',
      orderId,
      payout_verified: false,
      payouts_enabled: false,
      error:
        'Trasferimento bloccato: identificativo conto Stripe non valido o di test fittizio. Il Creator deve completare la verifica reale su Stripe Connect.',
    };
  }

  const metaForResolve: Record<string, any> = { ...meta };
  if (row.maker?.stripe_account_id && !metaForResolve.makerStripeAccountId) {
    metaForResolve.makerStripeAccountId = row.maker.stripe_account_id;
  } else if (
    !metaForResolve.makerStripeAccountId &&
    isValidLiveStripeAccountId(params.expectedMakerStripeAccountId)
  ) {
    metaForResolve.makerStripeAccountId = params.expectedMakerStripeAccountId.trim();
  }

  const resolved = await findMakerStripeAccount({
    makerUserId: resolvedMakerUserId || null,
    makerEmail: resolvedMakerEmail || null,
    makerName: resolvedMakerName || null,
    meta: metaForResolve,
  });

  if (!resolved.stripeAccountId || !isValidLiveStripeAccountId(resolved.stripeAccountId)) {
    return {
      success: false,
      status: 403,
      code: 'PAYOUT_ACCOUNT_MISSING',
      orderId,
      payout_verified: false,
      payouts_enabled: false,
      error:
        'Trasferimento fondi bloccato: il Creator non ha ancora collegato e verificato un conto Stripe Connect valido.',
    };
  }

  const unifiedAccount = await retrieveConnectedAccountUnified(resolved.stripeAccountId, stripe);
  const summary = unifiedAccount.summary;

  await persistCreatorStripeConnectState({
    stripeAccountId: resolved.stripeAccountId,
    userId: resolvedMakerUserId || null,
    email: resolvedMakerEmail || null,
    summary,
  });

  if (!summary.payoutVerified || !summary.payoutsEnabled || !summary.transfersActive) {
    return {
      success: false,
      status: 403,
      code: 'PAYOUT_ACCOUNT_NOT_VERIFIED',
      orderId,
      payout_verified: summary.payoutVerified,
      payouts_enabled: summary.payoutsEnabled,
      details_submitted: summary.detailsSubmitted,
      requirements_due: summary.requirementsDue,
      error:
        'Trasferimento bloccato: il conto Stripe Connect del Creator non è ancora verificato e attivo per i bonifici (payouts_enabled = false).',
    };
  }

  // 7. COMPUTE AUTHORITATIVE `maker_payout_amount`
  const piReceivedCents =
    paymentIntent.amount_received > 0 ? paymentIntent.amount_received : paymentIntent.amount;

  const storedPayoutEur =
    Number(row.maker_payout_amount) > 0
      ? Number(row.maker_payout_amount)
      : Number(meta.makerPayoutAmount) > 0
      ? Number(meta.makerPayoutAmount)
      : Number(row.price_maker_cents) > 0
      ? Number((Number(row.price_maker_cents) / 100).toFixed(2))
      : null;

  const mfgEur =
    parseMoney(meta.manufacturingEur) ||
    parseMoney(row.budget) ||
    (params.overrideGrossAmountCents ? Number(params.overrideGrossAmountCents) / 100 : 0);

  const shipEur = parseMoney(meta.shippingEur);
  const feeEur = parseMoney(meta.stripeFeeEur);

  const split = computeEscrowFinancialSplit({
    manufacturingEur: mfgEur > 0 ? mfgEur : null,
    shippingEur: shipEur,
    stripeFeeEur: feeEur,
    grossPaidCents: piReceivedCents,
    overrideMakerPayoutEur: storedPayoutEur,
  });

  const makerPayoutCents = Math.min(piReceivedCents, split.makerPayoutCents);
  if (!Number.isFinite(makerPayoutCents) || makerPayoutCents < 1) {
    return {
      success: false,
      status: 400,
      code: 'INVALID_PAYOUT_AMOUNT',
      orderId,
      error: 'Importo netto spettante al Maker (maker_payout_amount) non valido.',
    };
  }

  const makerPayoutEur = Number((makerPayoutCents / 100).toFixed(2));

  // 8. RE-READ DB IMMEDIATELY BEFORE STRIPE CALL FOR CONCURRENCY SAFETY
  const { data: freshRow } = await supabaseAdmin
    .from(table)
    .select('*')
    .eq('id', orderId)
    .maybeSingle();

  if (freshRow) {
    const freshState = extractEscrowShippingAndDisputeState(freshRow);
    if (freshState.stripeTransferId) {
      return {
        success: true,
        status: 200,
        alreadyTransferred: true,
        orderId,
        transferId: freshState.stripeTransferId,
        releasedAt: freshState.releasedAt,
        destination: resolved.stripeAccountId,
        makerPayoutAmount: makerPayoutEur,
        amountReleasedCents: makerPayoutCents,
        shippingStatus: freshState.shippingStatus,
        transferGroup,
        payout_verified: true,
        payouts_enabled: true,
      };
    }
    if (freshState.isDisputed) {
      return {
        success: false,
        status: 409,
        code: 'ESCROW_DISPUTED',
        orderId,
        shippingStatus: 'disputed',
        error: 'Rilascio Escrow bloccato: ordine passato in contestazione.',
      };
    }
    if (freshState.shippingStatus !== 'delivered') {
      return {
        success: false,
        status: 409,
        code: 'NOT_DELIVERED_YET',
        orderId,
        shippingStatus: freshState.shippingStatus,
        error: 'Rilascio Escrow bloccato: stato spedizione non consegnato.',
      };
    }
  }

  // 9. EXECUTE STRIPE TRANSFER WITH IDEMPOTENCY KEY
  const releasedAtIso = new Date().toISOString();
  console.log(
    `[Escrow Release on Delivery] Ordine: ${orderId} | PI: ${paymentIntentId} | Charge: ${sourceChargeId || 'balance'} | Account: ${resolved.stripeAccountId} | TransferGroup: ${transferGroup} | Maker Payout: €${makerPayoutEur.toFixed(2)}`
  );

  const transfer = await stripe.transfers.create(
    {
      amount: makerPayoutCents,
      currency: 'eur',
      destination: resolved.stripeAccountId,
      transfer_group: transferGroup,
      ...(sourceChargeId ? { source_transaction: sourceChargeId } : {}),
      metadata: {
        orderId,
        escrowRoomId: state.escrowRoomId || orderId,
        paymentIntentId,
        shippingStatus: 'delivered',
        triggerSource: params.triggerSource,
        makerPayoutEur: makerPayoutEur.toFixed(2),
        platformFeeEur: split.platformFeeEur.toFixed(2),
        feePercent: `${(split.platformFeeRate * 100).toFixed(0)}%`,
        releaseTimestamp: releasedAtIso,
        makerId: resolvedMakerUserId || '',
      },
    },
    {
      idempotencyKey: `escrow_release_${orderId}`,
    }
  );

  // 10. PERSIST `stripe_transfer_id`, `released_at`, `maker_payout_amount`, AND `status = 'completed'`
  const updatedNotes =
    table === 'broadcast_requests'
      ? serializeMergedBroadcastNotes(row.notes, {
          escrowRoomId: state.escrowRoomId || orderId,
          transferGroup,
          shippingStatus: 'delivered',
          paymentStatus: 'released_to_maker',
          escrowPaid: true,
          escrowReleased: true,
          escrowReleasedAt: releasedAtIso,
          releasedAt: releasedAtIso,
          stripeTransferId: transfer.id,
          stripePaymentIntentId: paymentIntentId,
          makerStripeAccountId: resolved.stripeAccountId,
          makerPayoutAmount: makerPayoutEur,
          makerPayoutCents,
          isCompleted: true,
          isDelivered: true,
          isClosed: true,
          isAccepted: false,
          deliveredAt: meta.deliveredAt || releasedAtIso,
        })
      : undefined;

  const { data: completedRow } = await updateOrderRowResilient({
    table,
    orderId,
    payload: {
      status: 'completed',
      shipping_status: 'delivered',
      stripe_transfer_id: transfer.id,
      released_at: releasedAtIso,
      maker_payout_amount: makerPayoutEur,
      escrow_paid: true,
      stripe_payment_intent_id: paymentIntentId,
      transfer_group: transferGroup,
      escrow_room_id: state.escrowRoomId || orderId,
      ...(table === 'broadcast_requests'
        ? {
            payment_status: 'released_to_maker',
            notes: updatedNotes,
          }
        : {
            escrow_released_at: releasedAtIso,
            updated_at: releasedAtIso,
          }),
    },
  });

  // 11. NON-BLOCKING EMAILS & REALTIME BROADCAST TO CLIENT + MAKER
  try {
    const { sendOrderLifecycleEmails } = await import('@/lib/email/notifications');
    await sendOrderLifecycleEmails({
      eventType: 'escrow_released',
      orderId,
      requestRow: completedRow || row,
      fallbackMakerEmail: resolvedMakerEmail || null,
      fallbackMakerName: resolvedMakerName || null,
      amountEur: makerPayoutEur,
      appOrigin: params.appOrigin || undefined,
    });
  } catch (mailErr: any) {
    console.error('[Escrow Release] Non-blocking email error:', mailErr);
  }

  await broadcastEscrowRealtimeEvent('order_completed_stage4', {
    rfpId: orderId,
    orderId,
    shippingStatus: 'delivered',
    stripeTransferId: transfer.id,
    releasedAt: releasedAtIso,
    makerPayoutAmount: makerPayoutEur,
    amount: `€ ${makerPayoutEur.toFixed(2).replace('.', ',')}`,
    makerId: resolvedMakerUserId || '',
    makerEmail: resolvedMakerEmail || '',
    makerName: resolvedMakerName || '',
    completedAt: releasedAtIso,
  });

  await broadcastEscrowRealtimeEvent('request_status_change', {
    requestId: orderId,
    rfpId: orderId,
    status: 'completed',
    shippingStatus: 'delivered',
    stripeTransferId: transfer.id,
    releasedAt: releasedAtIso,
    makerPayoutAmount: makerPayoutEur,
    isCompleted: true,
    isDelivered: true,
  });

  return {
    success: true,
    status: 200,
    alreadyTransferred: false,
    orderId,
    transferId: transfer.id,
    releasedAt: releasedAtIso,
    destination: resolved.stripeAccountId,
    makerPayoutAmount: makerPayoutEur,
    amountReleasedCents: makerPayoutCents,
    platformFeeCents: split.platformFeeCents,
    feePercent: Math.round(split.platformFeeRate * 100),
    shippingStatus: 'delivered',
    transferGroup,
    payout_verified: true,
    payouts_enabled: true,
  };
}

/**
 * Transitions shipping status cleanly (monotonically on broadcast_requests) and
 * automatically triggers Escrow release when status reaches `'delivered'`
 * (unless disputed or already released).
 */
export async function applyShippingStatusTransition(params: {
  orderId?: string | null;
  packlinkReference?: string | null;
  nextShippingStatus: CanonicalShippingStatus;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
  labelUrl?: string | null;
  carrier?: string | null;
  triggerSource: string;
  appOrigin?: string | null;
}): Promise<{
  found: boolean;
  blockedByDispute?: boolean;
  orderId?: string;
  shippingStatus?: CanonicalShippingStatus;
  row?: any;
  releaseResult?: ReleaseEscrowResult | null;
  error?: string;
}> {
  const cleanTrackParam =
    params.trackingNumber && !/^PF-UPS-\d+$/i.test(String(params.trackingNumber).trim())
      ? String(params.trackingNumber).trim()
      : null;

  const found = await findOrderForEscrow({
    orderId: params.orderId,
    packlinkReference: params.packlinkReference,
    trackingNumber: cleanTrackParam,
  });
  if (!found) {
    return { found: false, error: 'Ordine non trovato.' };
  }

  const { table, row } = found;
  const orderId = String(row.id);
  const state = extractEscrowShippingAndDisputeState(row);
  const meta = { ...state.meta };

  // Never override an active dispute!
  if (state.isDisputed) {
    return {
      found: true,
      blockedByDispute: true,
      orderId,
      shippingStatus: 'disputed',
      row,
      releaseResult: {
        success: false,
        status: 409,
        code: 'ESCROW_DISPUTED',
        orderId,
        shippingStatus: 'disputed',
        error: 'Aggiornamento rilascio bloccato: ordine in contestazione (disputed).',
      },
    };
  }

  // Enforce monotonic progression (e.g. ignore delayed `in_transit` event after `delivered`)
  const currentRank = SHIPPING_STATUS_RANK[state.shippingStatus] ?? 0;
  const targetRank = SHIPPING_STATUS_RANK[params.nextShippingStatus] ?? 0;
  const effectiveShippingStatus: CanonicalShippingStatus =
    targetRank >= currentRank ? params.nextShippingStatus : state.shippingStatus;

  const nowIso = new Date().toISOString();
  const rowTrackClean =
    row.tracking_number && !/^PF-UPS-\d+$/i.test(String(row.tracking_number).trim())
      ? String(row.tracking_number).trim()
      : null;
  const metaTrackClean =
    meta.trackingNumber && !/^PF-UPS-\d+$/i.test(String(meta.trackingNumber).trim())
      ? String(meta.trackingNumber).trim()
      : null;

  const resolvedPackRef =
    (params.packlinkReference && String(params.packlinkReference).trim()) ||
    row.packlink_reference ||
    meta.packlinkReference ||
    undefined;
  const resolvedTracking =
    cleanTrackParam ||
    rowTrackClean ||
    metaTrackClean ||
    resolvedPackRef ||
    undefined;
  const resolvedTrackingUrl =
    (params.trackingUrl && String(params.trackingUrl).trim()) ||
    row.tracking_url ||
    meta.trackingUrl ||
    undefined;
  const resolvedLabelUrl =
    (params.labelUrl && String(params.labelUrl).trim()) ||
    row.shipping_label_url ||
    meta.shippingLabelUrl ||
    undefined;
  const resolvedCarrier =
    (params.carrier && String(params.carrier).trim()) ||
    row.shipping_carrier ||
    meta.shippingCarrier ||
    undefined;

  let nextOrderStatus = row.status || 'PAGATA IN ESCROW';
  if (effectiveShippingStatus === 'in_transit') {
    nextOrderStatus = 'Spedito (In transito al corriere)';
  } else if (effectiveShippingStatus === 'out_for_delivery') {
    nextOrderStatus = 'In consegna';
  } else if (effectiveShippingStatus === 'delivered') {
    nextOrderStatus = state.stripeTransferId ? 'completed' : 'Consegnato';
  }

  const isShippedFlag =
    effectiveShippingStatus === 'in_transit' ||
    effectiveShippingStatus === 'out_for_delivery' ||
    effectiveShippingStatus === 'delivered' ||
    meta.isShipped === true;

  const nextNotes = serializeMergedBroadcastNotes(row.notes, {
    shippingStatus: effectiveShippingStatus,
    isShipped: isShippedFlag,
    isDelivered: effectiveShippingStatus === 'delivered' || meta.isDelivered === true,
    shippedAt: meta.shippedAt || (isShippedFlag ? nowIso : undefined),
    deliveredAt:
      effectiveShippingStatus === 'delivered' ? meta.deliveredAt || nowIso : undefined,
    ...(resolvedPackRef ? { packlinkReference: resolvedPackRef } : {}),
    ...(resolvedTracking ? { trackingNumber: resolvedTracking } : {}),
    ...(resolvedTrackingUrl ? { trackingUrl: resolvedTrackingUrl } : {}),
    ...(resolvedLabelUrl ? { shippingLabelUrl: resolvedLabelUrl } : {}),
    ...(resolvedCarrier ? { shippingCarrier: resolvedCarrier } : {}),
  });

  const { data: updatedRow, error: updErr } = await updateOrderRowResilient({
    table,
    orderId,
    payload: {
      status: nextOrderStatus,
      shipping_status: effectiveShippingStatus,
      ...(resolvedPackRef ? { packlink_reference: resolvedPackRef } : {}),
      ...(resolvedTracking ? { tracking_number: resolvedTracking } : {}),
      ...(resolvedTrackingUrl ? { tracking_url: resolvedTrackingUrl } : {}),
      ...(resolvedLabelUrl ? { shipping_label_url: resolvedLabelUrl } : {}),
      ...(resolvedCarrier ? { shipping_carrier: resolvedCarrier } : {}),
      notes: nextNotes,
    },
  });

  if (updErr) {
    return {
      found: true,
      orderId,
      error: updErr.message || 'Errore aggiornamento stato spedizione.',
    };
  }

  if (
    effectiveShippingStatus === 'in_transit' ||
    effectiveShippingStatus === 'out_for_delivery'
  ) {
    await broadcastEscrowRealtimeEvent('parcel_shipped', {
      rfpId: orderId,
      trackingNumber: resolvedTracking || '',
      trackingUrl: resolvedTrackingUrl || '',
      carrier: resolvedCarrier || '',
      shippingStatus: effectiveShippingStatus,
      shippedAt: meta.shippedAt || nowIso,
    });
  }

  await broadcastEscrowRealtimeEvent('request_status_change', {
    requestId: orderId,
    rfpId: orderId,
    status: nextOrderStatus,
    shippingStatus: effectiveShippingStatus,
    trackingNumber: resolvedTracking,
  });

  let releaseResult: ReleaseEscrowResult | null = null;
  if (effectiveShippingStatus === 'delivered') {
    releaseResult = await releaseEscrowOnDelivery({
      orderId,
      packlinkReference: resolvedPackRef || null,
      triggerSource: params.triggerSource,
      appOrigin: params.appOrigin || null,
    });
  }

  return {
    found: true,
    orderId,
    shippingStatus: effectiveShippingStatus,
    row: updatedRow || row,
    releaseResult,
  };
}
