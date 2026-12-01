import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe } from '@/lib/stripe/stripeClient';

export function isUuid(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value).trim()
  );
}

export function isValidEmail(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim());
}

export function toProfileRowId(email: string): string {
  return (
    'USER-PROFILE-' +
    email
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]/g, '_')
  );
}

export interface ParsedBroadcastNotes {
  rawObj: Record<string, any> | null;
  meta: Record<string, any>;
  hasMetaWrapper: boolean;
  plainText: string;
}

export function parseBroadcastNotes(rawNotes: unknown): ParsedBroadcastNotes {
  if (!rawNotes) {
    return { rawObj: null, meta: {}, hasMetaWrapper: false, plainText: '' };
  }

  if (typeof rawNotes === 'object') {
    const obj = rawNotes as Record<string, any>;
    if (obj.meta && typeof obj.meta === 'object') {
      return {
        rawObj: obj,
        meta: obj.meta as Record<string, any>,
        hasMetaWrapper: true,
        plainText: typeof obj.text === 'string' ? obj.text : '',
      };
    }
    return {
      rawObj: obj,
      meta: obj,
      hasMetaWrapper: false,
      plainText: typeof obj.text === 'string' ? obj.text : '',
    };
  }

  const str = String(rawNotes).trim();
  if (str.startsWith('{')) {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object') {
        if (obj.meta && typeof obj.meta === 'object') {
          return {
            rawObj: obj,
            meta: obj.meta as Record<string, any>,
            hasMetaWrapper: true,
            plainText: typeof obj.text === 'string' ? obj.text : '',
          };
        }
        return {
          rawObj: obj,
          meta: obj,
          hasMetaWrapper: false,
          plainText: typeof obj.text === 'string' ? obj.text : '',
        };
      }
    } catch {
      // Plain text notes fallback
    }
  }

  return { rawObj: null, meta: {}, hasMetaWrapper: false, plainText: str };
}

export function serializeMergedBroadcastNotes(
  rawNotes: unknown,
  metaUpdates: Record<string, any>
): string {
  const parsed = parseBroadcastNotes(rawNotes);
  const cleanedUpdates: Record<string, any> = {};
  for (const [key, value] of Object.entries(metaUpdates)) {
    if (value !== undefined) {
      cleanedUpdates[key] = value;
    }
  }

  if (parsed.rawObj && parsed.hasMetaWrapper) {
    return JSON.stringify({
      ...parsed.rawObj,
      meta: {
        ...parsed.meta,
        ...cleanedUpdates,
      },
    });
  }

  if (parsed.rawObj) {
    return JSON.stringify({
      ...parsed.rawObj,
      ...cleanedUpdates,
    });
  }

  return JSON.stringify({
    text: parsed.plainText,
    meta: {
      ...cleanedUpdates,
    },
  });
}

export function parseMoney(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.,-]/g, '').replace(',', '.');
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }
  return 0;
}

export function calculatePlatformFeeRate(grossEur: number): number {
  if (grossEur <= 250) return 0.15;
  if (grossEur <= 1500) return 0.1;
  return 0.07;
}

export async function findMakerStripeAccount(params: {
  makerUserId?: string | null;
  makerEmail?: string | null;
  makerName?: string | null;
  meta?: Record<string, any>;
}): Promise<{ stripeAccountId: string | null; transfersActive: boolean }> {
  let candidateAcctId: string | null = null;

  const metaAcct = params.meta?.makerStripeAccountId;
  if (typeof metaAcct === 'string' && metaAcct.trim().startsWith('acct_')) {
    candidateAcctId = metaAcct.trim();
  }

  // 1. Check profiles table (UUID or email)
  if (!candidateAcctId) {
    try {
      if (isUuid(params.makerUserId)) {
        const { data: prof } = await supabaseAdmin
          .from('profiles')
          .select('stripe_account_id')
          .eq('id', params.makerUserId!.trim())
          .maybeSingle();
        if (prof?.stripe_account_id?.startsWith('acct_')) {
          candidateAcctId = prof.stripe_account_id.trim();
        }
      }
      if (!candidateAcctId && isValidEmail(params.makerEmail)) {
        const { data: profByEmail } = await supabaseAdmin
          .from('profiles')
          .select('stripe_account_id')
          .ilike('email', params.makerEmail!.trim())
          .maybeSingle();
        if (profByEmail?.stripe_account_id?.startsWith('acct_')) {
          candidateAcctId = profByEmail.stripe_account_id.trim();
        }
      }
    } catch {
      // profiles lookup is best-effort
    }
  }

  // 2. Check USER-PROFILE-* records inside broadcast_requests
  if (!candidateAcctId && isValidEmail(params.makerEmail)) {
    try {
      const profileId = toProfileRowId(params.makerEmail!);
      const { data: userProf } = await supabaseAdmin
        .from('broadcast_requests')
        .select('notes')
        .eq('id', profileId)
        .maybeSingle();
      if (userProf?.notes) {
        const parsed = parseBroadcastNotes(userProf.notes);
        const acct =
          parsed.meta?.stripeAccountId ||
          parsed.meta?.payoutConfig?.stripeAccountId ||
          parsed.meta?.creatorData?.stripeAccountId;
        if (typeof acct === 'string' && acct.trim().startsWith('acct_')) {
          candidateAcctId = acct.trim();
        }
      }
    } catch {
      // non-blocking
    }
  }

  if (!candidateAcctId && (params.makerName || params.makerUserId)) {
    try {
      const { data: allProfiles } = await supabaseAdmin
        .from('broadcast_requests')
        .select('id, client_email, maker_name, notes')
        .like('id', 'USER-PROFILE-%')
        .limit(100);
      if (Array.isArray(allProfiles)) {
        const normName = (params.makerName || '').toLowerCase().trim();
        const normId = (params.makerUserId || '').toLowerCase().trim();
        for (const row of allProfiles) {
          const parsed = parseBroadcastNotes(row.notes);
          const pName = String(parsed.meta?.name || row.maker_name || '')
            .toLowerCase()
            .trim();
          const pEmail = String(parsed.meta?.email || row.client_email || '')
            .toLowerCase()
            .trim();
          const pId = String(parsed.meta?.id || row.id || '')
            .toLowerCase()
            .trim();
          const matches =
            (normId && (pId === normId || pEmail === normId)) ||
            (normName && pName === normName);
          if (matches) {
            const acct =
              parsed.meta?.stripeAccountId ||
              parsed.meta?.payoutConfig?.stripeAccountId ||
              parsed.meta?.creatorData?.stripeAccountId;
            if (typeof acct === 'string' && acct.trim().startsWith('acct_')) {
              candidateAcctId = acct.trim();
              break;
            }
          }
        }
      }
    } catch {
      // non-blocking
    }
  }

  if (!candidateAcctId) {
    return { stripeAccountId: null, transfersActive: false };
  }

  // Verify destination account actually supports transfers before passing transfer_data
  try {
    const account = await stripe.accounts.retrieve(candidateAcctId);
    const transfersActive =
      account.capabilities?.transfers === 'active' ||
      Boolean(account.charges_enabled && account.payouts_enabled);
    return { stripeAccountId: candidateAcctId, transfersActive };
  } catch {
    return { stripeAccountId: candidateAcctId, transfersActive: false };
  }
}

async function broadcastEscrowPaidRealtime(payload: {
  rfpId: string;
  paymentIntentId?: string | null;
  amountTotalCents?: number | null;
  paidAt: string;
  makerName?: string;
  makerEmail?: string;
  makerUserId?: string;
  clientId?: string;
  clientEmail?: string;
  manufacturingEur?: number;
  shippingEur?: number;
}): Promise<void> {
  try {
    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!supabaseUrl || !serviceKey) return;

    await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          {
            topic: 'printforge_global_sync',
            event: 'escrow_payment_completed',
            payload,
          },
        ],
      }),
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(2500) : undefined,
    });
  } catch {
    // Non-blocking best-effort broadcast alongside Postgres Changes
  }
}

export async function markBroadcastRequestPaidInEscrow(params: {
  orderId: string;
  sessionId?: string | null;
  paymentIntentId?: string | null;
  amountTotalCents?: number | null;
  paymentMethod?: string | null;
  manufacturingEur?: number | null;
  shippingEur?: number | null;
  stripeFeeEur?: number | null;
  clientEmail?: string | null;
  makerName?: string | null;
  makerEmail?: string | null;
  makerUserId?: string | null;
}): Promise<{ found: boolean; updated: boolean; row?: any; error?: string }> {
  const { orderId } = params;
  if (!orderId) return { found: false, updated: false };

  const { data: row, error: fetchErr } = await supabaseAdmin
    .from('broadcast_requests')
    .select('*')
    .eq('id', orderId)
    .maybeSingle();

  if (fetchErr) {
    return { found: false, updated: false, error: fetchErr.message };
  }
  if (!row) {
    return { found: false, updated: false };
  }

  const parsed = parseBroadcastNotes(row.notes);
  const existingMeta = parsed.meta || {};

  const mfgEur =
    params.manufacturingEur && params.manufacturingEur > 0
      ? params.manufacturingEur
      : parseMoney(existingMeta.pendingManufacturingEur) ||
        parseMoney(existingMeta.manufacturingEur) ||
        parseMoney(row.budget);

  const shipEur =
    params.shippingEur !== undefined && params.shippingEur !== null
      ? Math.max(0, params.shippingEur)
      : parseMoney(existingMeta.pendingShippingEur) ||
        parseMoney(existingMeta.shippingEur);

  const feeEur =
    params.stripeFeeEur !== undefined && params.stripeFeeEur !== null
      ? Math.max(0, params.stripeFeeEur)
      : parseMoney(existingMeta.pendingStripeFeeEur) ||
        parseMoney(existingMeta.stripeFeeEur);

  const paidTotalEur =
    params.amountTotalCents && params.amountTotalCents > 0
      ? Number((params.amountTotalCents / 100).toFixed(2))
      : parseMoney(existingMeta.pendingTotalEur) ||
        Number((mfgEur + shipEur + feeEur).toFixed(2));

  const effectiveMakerName =
    row.maker_name || existingMeta.makerName || params.makerName || undefined;
  const effectiveMakerEmail =
    existingMeta.makerEmail || params.makerEmail || undefined;
  const effectiveMakerUserId =
    row.maker_id || existingMeta.maker_id || existingMeta.makerUserId || params.makerUserId || undefined;
  const paidAtIso = existingMeta.paidAt || row.paid_at || new Date().toISOString();

  const mergedNotes = serializeMergedBroadcastNotes(row.notes, {
    requestId: row.request_id || row.id,
    isAccepted: true,
    escrowPaid: true,
    paymentStatus: 'paid_in_escrow',
    paidAt: paidAtIso,
    stripeCheckoutSessionId:
      params.sessionId || existingMeta.stripeCheckoutSessionId || undefined,
    stripePaymentIntentId:
      params.paymentIntentId ||
      row.stripe_payment_intent_id ||
      existingMeta.stripePaymentIntentId ||
      undefined,
    paymentMethod:
      params.paymentMethod || existingMeta.paymentMethod || 'stripe_card',
    manufacturingEur:
      mfgEur > 0 ? Number(mfgEur.toFixed(2)) : existingMeta.manufacturingEur,
    shippingEur: Number(shipEur.toFixed(2)),
    stripeFeeEur: Number(feeEur.toFixed(2)),
    totalPaidEur:
      paidTotalEur > 0 ? Number(paidTotalEur.toFixed(2)) : undefined,
    makerName: effectiveMakerName,
    makerEmail: effectiveMakerEmail,
    makerUserId: effectiveMakerUserId,
    maker_id: isUuid(effectiveMakerUserId) ? effectiveMakerUserId : undefined,
  });

  const baseUpdatePayload: Record<string, any> = {
    status: 'PAGATA IN ESCROW',
    notes: mergedNotes,
  };

  if (params.paymentIntentId) {
    baseUpdatePayload.stripe_payment_intent_id = params.paymentIntentId;
  }
  if (effectiveMakerName && !row.maker_name) {
    baseUpdatePayload.maker_name = effectiveMakerName;
  }
  if (isUuid(effectiveMakerUserId) && !row.maker_id) {
    baseUpdatePayload.maker_id = effectiveMakerUserId;
  }
  if (mfgEur > 0) {
    baseUpdatePayload.budget = '€ ' + mfgEur.toFixed(2).replace('.', ',');
  }

  const strictUpdatePayload: Record<string, any> = {
    ...baseUpdatePayload,
    escrow_paid: true,
    payment_status: 'paid_in_escrow',
    paid_at: paidAtIso,
  };

  let { data: updatedRow, error: updateErr } = await supabaseAdmin
    .from('broadcast_requests')
    .update(strictUpdatePayload)
    .eq('id', orderId)
    .select('*')
    .maybeSingle();

  if (updateErr) {
    const errMsg = String(updateErr.message || '');
    if (
      errMsg.includes('escrow_paid') ||
      errMsg.includes('payment_status') ||
      errMsg.includes('paid_at') ||
      errMsg.includes('maker_id') ||
      String(updateErr.code || '') === 'PGRST204' ||
      String(updateErr.code || '') === '42703'
    ) {
      const legacyPayload = { ...baseUpdatePayload };
      if (errMsg.includes('maker_id')) delete legacyPayload.maker_id;
      ({ data: updatedRow, error: updateErr } = await supabaseAdmin
        .from('broadcast_requests')
        .update(legacyPayload)
        .eq('id', orderId)
        .select('*')
        .maybeSingle());
    }
  }

  if (updateErr) {
    return { found: true, updated: false, error: updateErr.message };
  }

  await broadcastEscrowPaidRealtime({
    rfpId: orderId,
    paymentIntentId: params.paymentIntentId || row.stripe_payment_intent_id || null,
    amountTotalCents: params.amountTotalCents || null,
    paidAt: paidAtIso,
    makerName: effectiveMakerName || '',
    makerEmail: effectiveMakerEmail || '',
    makerUserId: effectiveMakerUserId ? String(effectiveMakerUserId) : '',
    clientId: String(row.client_id || existingMeta.client_id || existingMeta.userId || ''),
    clientEmail: String(row.client_email || existingMeta.clientEmail || params.clientEmail || ''),
    manufacturingEur: mfgEur > 0 ? Number(mfgEur.toFixed(2)) : undefined,
    shippingEur: Number(shipEur.toFixed(2)),
  });

  return { found: true, updated: true, row: updatedRow };
}

export async function markBroadcastRequestRefunded(params: {
  orderId?: string | null;
  paymentIntentId?: string | null;
}): Promise<{ found: boolean; updated: boolean; error?: string }> {
  let row: any = null;

  if (params.orderId) {
    const { data } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('id', params.orderId)
      .maybeSingle();
    row = data;
  }

  if (!row && params.paymentIntentId) {
    const { data } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('stripe_payment_intent_id', params.paymentIntentId)
      .maybeSingle();
    row = data;
  }

  if (!row) {
    return { found: false, updated: false };
  }

  const mergedNotes = serializeMergedBroadcastNotes(row.notes, {
    escrowPaid: false,
    paymentStatus: 'refunded',
    refundedAt: new Date().toISOString(),
  });

  let { error } = await supabaseAdmin
    .from('broadcast_requests')
    .update({
      status: 'RIMBORSATA',
      escrow_paid: false,
      payment_status: 'refunded',
      notes: mergedNotes,
    })
    .eq('id', row.id);

  if (error) {
    ({ error } = await supabaseAdmin
      .from('broadcast_requests')
      .update({
        status: 'RIMBORSATA',
        notes: mergedNotes,
      })
      .eq('id', row.id));
  }

  if (error) {
    return { found: true, updated: false, error: error.message };
  }

  return { found: true, updated: true };
}
