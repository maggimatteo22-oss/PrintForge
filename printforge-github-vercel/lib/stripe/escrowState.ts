import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  cleanEnvValue,
  createUserScopedSupabaseClient,
  normalizeSupabaseBaseUrl,
} from '@/lib/supabase/serverAuth';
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

export interface CreatorStripeConnectSummary {
  stripeAccountId: string | null;
  payoutVerified: boolean;
  payoutsEnabled: boolean;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
  transfersActive: boolean;
  requirementsDue: string[];
  disabledReason: string | null;
  externalAccountLast4: string | null;
  bankName: string | null;
}

export function isValidLiveStripeAccountId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith('acct_')) return false;
  if (trimmed.startsWith('acct_test_') || trimmed.includes('mock') || trimmed.includes('fake')) {
    return false;
  }
  return trimmed.length >= 10;
}

export function summarizeStripeConnectAccount(account: Stripe.Account): CreatorStripeConnectSummary {
  const payoutsEnabled = Boolean(account.payouts_enabled);
  const chargesEnabled = Boolean(account.charges_enabled);
  const detailsSubmitted = Boolean(account.details_submitted);
  const transfersCapabilityActive = account.capabilities?.transfers === 'active';
  const payoutVerified = Boolean(payoutsEnabled && detailsSubmitted);
  const transfersActive = Boolean(payoutVerified && (transfersCapabilityActive || chargesEnabled));
  const requirementsDue = Array.isArray(account.requirements?.currently_due)
    ? account.requirements!.currently_due
    : [];
  const disabledReason = account.requirements?.disabled_reason || null;

  let externalAccountLast4: string | null = null;
  let bankName: string | null = null;
  const firstExt = account.external_accounts?.data?.[0] as any;
  if (firstExt) {
    if (firstExt.last4) externalAccountLast4 = String(firstExt.last4);
    if (firstExt.bank_name) bankName = String(firstExt.bank_name);
  }

  return {
    stripeAccountId: account.id,
    payoutVerified,
    payoutsEnabled,
    chargesEnabled,
    detailsSubmitted,
    transfersActive,
    requirementsDue,
    disabledReason,
    externalAccountLast4,
    bankName,
  };
}

export async function persistCreatorStripeConnectState(params: {
  stripeAccountId: string;
  userId?: string | null;
  email?: string | null;
  userAccessToken?: string | null;
  summary: CreatorStripeConnectSummary;
  accountHolder?: string | null;
  ibanNormalized?: string | null;
  ibanFormatted?: string | null;
  ibanMasked?: string | null;
  ibanCountry?: string | null;
  taxId?: string | null;
}): Promise<{ resolvedEmail: string | null; resolvedUserId: string | null; dbError?: string | null }> {
  const cleanAccountId = params.stripeAccountId.trim();
  let resolvedEmail = isValidEmail(params.email) ? params.email!.toLowerCase().trim() : null;
  let resolvedUserId = isUuid(params.userId) ? params.userId!.trim() : null;
  const scopedClient = createUserScopedSupabaseClient(params.userAccessToken);
  const serviceKeyConfigured = Boolean(
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
      !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder-service-key')
  );
  const dbClient = serviceKeyConfigured ? supabaseAdmin : scopedClient || supabaseAdmin;
  let dbWriteErrors: string[] = [];

  // 1. Resolve matching profile record by userId / stripeAccountId / email
  try {
    let profRow: any = null;
    if (resolvedUserId) {
      const { data } = await dbClient
        .from('profiles')
        .select('id, email, full_name, stripe_account_id')
        .eq('id', resolvedUserId)
        .maybeSingle();
      profRow = data;
    }
    if (!profRow) {
      const { data } = await dbClient
        .from('profiles')
        .select('id, email, full_name, stripe_account_id')
        .eq('stripe_account_id', cleanAccountId)
        .maybeSingle();
      profRow = data;
    }
    if (!profRow && resolvedEmail) {
      const { data } = await dbClient
        .from('profiles')
        .select('id, email, full_name, stripe_account_id')
        .ilike('email', resolvedEmail)
        .maybeSingle();
      profRow = data;
    }

    if (profRow) {
      if (!resolvedUserId && isUuid(profRow.id)) resolvedUserId = String(profRow.id).trim();
      if (!resolvedEmail && isValidEmail(profRow.email)) {
        resolvedEmail = String(profRow.email).toLowerCase().trim();
      }
    }

    const baseProfileUpdate: Record<string, any> = {
      stripe_account_id: cleanAccountId,
      stripe_charges_enabled: params.summary.chargesEnabled,
      stripe_payouts_enabled: params.summary.payoutsEnabled,
      stripe_details_submitted: params.summary.detailsSubmitted,
      updated_at: new Date().toISOString(),
    };
    const extendedProfileUpdate: Record<string, any> = {
      ...baseProfileUpdate,
      payout_verified: params.summary.payoutVerified,
      ...(params.accountHolder ? { bank_account_holder: params.accountHolder } : {}),
      ...(params.ibanMasked ? { iban_masked: params.ibanMasked } : {}),
      ...(params.ibanCountry ? { iban_country: params.ibanCountry } : {}),
      ...(params.summary.payoutVerified ? { stripe_verified_at: new Date().toISOString() } : {}),
    };

    const runProfilesWrite = async (client: any) => {
      if (profRow) {
        const targetCol = resolvedUserId ? 'id' : resolvedEmail ? 'email' : null;
        const targetVal = resolvedUserId || resolvedEmail;
        if (!targetCol || !targetVal) return null;
        const { error: extErr } = await client
          .from('profiles')
          .update(extendedProfileUpdate)
          .eq(targetCol, targetVal);
        if (extErr) {
          const { error: baseErr } = await client
            .from('profiles')
            .update(baseProfileUpdate)
            .eq(targetCol, targetVal);
          return baseErr || null;
        }
        return null;
      }
      if (resolvedUserId && resolvedEmail) {
        const upsertPayload = {
          id: resolvedUserId,
          email: resolvedEmail,
          full_name: params.accountHolder || resolvedEmail.split('@')[0],
          role: 'maker',
          ...extendedProfileUpdate,
        };
        const { error: upExtErr } = await client
          .from('profiles')
          .upsert(upsertPayload, { onConflict: 'id' });
        if (upExtErr) {
          const { error: upBaseErr } = await client
            .from('profiles')
            .upsert(
              {
                id: resolvedUserId,
                email: resolvedEmail,
                full_name: params.accountHolder || resolvedEmail.split('@')[0],
                role: 'maker',
                ...baseProfileUpdate,
              },
              { onConflict: 'id' }
            );
          return upBaseErr || null;
        }
      }
      return null;
    };

    let profWriteErr = await runProfilesWrite(dbClient);
    if (profWriteErr && scopedClient && dbClient !== scopedClient) {
      profWriteErr = await runProfilesWrite(scopedClient);
    }
    if (profWriteErr?.message) {
      dbWriteErrors.push(`profiles: ${profWriteErr.message}`);
    }
  } catch (err: any) {
    if (err?.message) dbWriteErrors.push(`profiles: ${err.message}`);
  }

  // 2. Sync canonical USER-PROFILE-* row inside broadcast_requests
  let profileRow: any = null;
  if (resolvedEmail) {
    const profileId = toProfileRowId(resolvedEmail);
    const { data } = await dbClient
      .from('broadcast_requests')
      .select('*')
      .eq('id', profileId)
      .maybeSingle();
    profileRow = data;
  }

  if (!profileRow) {
    const { data: candidates } = await dbClient
      .from('broadcast_requests')
      .select('*')
      .like('id', 'USER-PROFILE-%')
      .limit(150);
    if (Array.isArray(candidates)) {
      for (const cand of candidates) {
        const meta = parseBroadcastNotes(cand.notes).meta;
        const acct = meta?.stripeAccountId || meta?.payoutConfig?.stripeAccountId;
        const candUid = String(meta?.id || meta?.userId || cand.client_id || '').trim();
        if (
          (acct && String(acct).trim() === cleanAccountId) ||
          (resolvedUserId && candUid === resolvedUserId)
        ) {
          profileRow = cand;
          break;
        }
      }
    }
  }

  if (profileRow || resolvedEmail) {
    const existingMeta = profileRow ? parseBroadcastNotes(profileRow.notes).meta : {};
    if (!resolvedEmail && isValidEmail(existingMeta.email || profileRow?.client_email)) {
      resolvedEmail = String(existingMeta.email || profileRow?.client_email).toLowerCase().trim();
    }
    if (!resolvedUserId && isUuid(existingMeta.id || profileRow?.client_id)) {
      resolvedUserId = String(existingMeta.id || profileRow?.client_id).trim();
    }

    const existingPayout = existingMeta.payoutConfig || {};
    const mergedPayoutConfig: Record<string, any> = {
      ...existingPayout,
      ...(params.accountHolder ? { accountHolder: params.accountHolder } : {}),
      ...(params.ibanNormalized ? { iban: params.ibanNormalized } : {}),
      ...(params.ibanFormatted ? { ibanFormatted: params.ibanFormatted } : {}),
      ...(params.ibanMasked ? { ibanMasked: params.ibanMasked } : {}),
      ...(params.ibanCountry ? { country: params.ibanCountry } : {}),
      ...(params.taxId !== undefined && params.taxId !== null ? { taxId: params.taxId } : {}),
      stripeAccountId: cleanAccountId,
      payout_verified: params.summary.payoutVerified,
      payouts_enabled: params.summary.payoutsEnabled,
      charges_enabled: params.summary.chargesEnabled,
      details_submitted: params.summary.detailsSubmitted,
      requirements_due: params.summary.requirementsDue,
      disabled_reason: params.summary.disabledReason,
      external_account_last4:
        params.summary.externalAccountLast4 || existingPayout.external_account_last4 || null,
      bank_name: params.summary.bankName || existingPayout.bank_name || null,
      verificationStatus: params.summary.payoutVerified ? 'verified' : 'pending_stripe_kyc',
      configuredAt: existingPayout.configuredAt || new Date().toISOString(),
      ...(params.summary.payoutVerified ? { verifiedAt: new Date().toISOString() } : {}),
    };

    const resolvedName =
      existingMeta.name ||
      params.accountHolder ||
      (resolvedEmail ? resolvedEmail.split('@')[0] : 'Creator');

    const mergedMeta: Record<string, any> = {
      ...existingMeta,
      ...(resolvedUserId ? { id: resolvedUserId, userId: resolvedUserId } : {}),
      ...(resolvedEmail ? { email: resolvedEmail } : {}),
      name: resolvedName,
      role: existingMeta.role || 'creator',
      stripeAccountId: cleanAccountId,
      stripeConnected: params.summary.payoutVerified,
      payoutVerified: params.summary.payoutVerified,
      payoutsEnabled: params.summary.payoutsEnabled,
      chargesEnabled: params.summary.chargesEnabled,
      detailsSubmitted: params.summary.detailsSubmitted,
      stripeRequirementsDue: params.summary.requirementsDue,
      stripeDisabledReason: params.summary.disabledReason,
      payoutConfig: mergedPayoutConfig,
      syncedAt: new Date().toISOString(),
    };
    delete mergedMeta.password;

    const targetRowId = profileRow?.id || toProfileRowId(resolvedEmail!);
    let brErr: any = null;
    if (profileRow) {
      ({ error: brErr } = await dbClient
        .from('broadcast_requests')
        .update({
          notes: JSON.stringify(mergedMeta),
          ...(resolvedUserId && !profileRow.client_id ? { client_id: resolvedUserId } : {}),
        })
        .eq('id', targetRowId));
    } else if (resolvedEmail) {
      const insertBase: Record<string, any> = {
        id: targetRowId,
        title: 'PF Profile: ' + resolvedName,
        client_name: resolvedName,
        client_email: resolvedEmail,
        status: 'SYSTEM_USER_PROFILE',
        maker_name: resolvedName,
        notes: JSON.stringify(mergedMeta),
      };
      const withIsolation = {
        ...insertBase,
        request_id: targetRowId,
        ...(resolvedUserId ? { client_id: resolvedUserId } : {}),
      };
      ({ error: brErr } = await dbClient
        .from('broadcast_requests')
        .upsert(withIsolation, { onConflict: 'id' }));
      if (brErr) {
        ({ error: brErr } = await dbClient
          .from('broadcast_requests')
          .upsert(insertBase, { onConflict: 'id' }));
      }
    }

    if (brErr && scopedClient && dbClient !== scopedClient) {
      ({ error: brErr } = await scopedClient
        .from('broadcast_requests')
        .upsert(
          {
            id: targetRowId,
            request_id: targetRowId,
            ...(resolvedUserId ? { client_id: resolvedUserId } : {}),
            title: 'PF Profile: ' + resolvedName,
            client_name: resolvedName,
            client_email: resolvedEmail || '',
            status: 'SYSTEM_USER_PROFILE',
            maker_name: resolvedName,
            notes: JSON.stringify(mergedMeta),
          },
          { onConflict: 'id' }
        ));
    }
    if (brErr?.message) {
      dbWriteErrors.push(`broadcast_requests: ${brErr.message}`);
    }

    // 3. Broadcast Realtime notification so open browser/mobile clients refresh badges live
    try {
      const supabaseUrl = normalizeSupabaseBaseUrl(
        process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL
      );
      const serviceKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
      if (supabaseUrl && serviceKey && !serviceKey.includes('placeholder-service-key') && resolvedEmail) {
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
                event: 'user_profile_updated',
                payload: {
                  email: resolvedEmail,
                  stripeAccountId: cleanAccountId,
                  stripeConnected: params.summary.payoutVerified,
                  payoutVerified: params.summary.payoutVerified,
                  payoutsEnabled: params.summary.payoutsEnabled,
                  chargesEnabled: params.summary.chargesEnabled,
                  detailsSubmitted: params.summary.detailsSubmitted,
                  payoutConfig: mergedPayoutConfig,
                },
              },
            ],
          }),
          signal:
            typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
              ? AbortSignal.timeout(2500)
              : undefined,
        });
      }
    } catch {
      // Non-blocking
    }
  }

  return {
    resolvedEmail,
    resolvedUserId,
    dbError: dbWriteErrors.length > 0 ? dbWriteErrors.join(' | ') : null,
  };
}

export async function findMakerStripeAccount(params: {
  makerUserId?: string | null;
  makerEmail?: string | null;
  makerName?: string | null;
  meta?: Record<string, any>;
}): Promise<{
  stripeAccountId: string | null;
  transfersActive: boolean;
  payoutVerified: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
  requirementsDue: string[];
}> {
  let candidateAcctId: string | null = null;

  const metaAcct = params.meta?.makerStripeAccountId;
  if (isValidLiveStripeAccountId(metaAcct)) {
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
        if (isValidLiveStripeAccountId(prof?.stripe_account_id)) {
          candidateAcctId = prof.stripe_account_id.trim();
        }
      }
      if (!candidateAcctId && isValidEmail(params.makerEmail)) {
        const { data: profByEmail } = await supabaseAdmin
          .from('profiles')
          .select('stripe_account_id')
          .ilike('email', params.makerEmail!.trim())
          .maybeSingle();
        if (isValidLiveStripeAccountId(profByEmail?.stripe_account_id)) {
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
        if (isValidLiveStripeAccountId(acct)) {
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
            if (isValidLiveStripeAccountId(acct)) {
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
    return {
      stripeAccountId: null,
      transfersActive: false,
      payoutVerified: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      chargesEnabled: false,
      requirementsDue: [],
    };
  }

  // Verify live Stripe Connect account verification & payout status
  try {
    const account = await stripe.accounts.retrieve(candidateAcctId, {
      expand: ['external_accounts'],
    });
    const summary = summarizeStripeConnectAccount(account);
    return {
      stripeAccountId: candidateAcctId,
      transfersActive: summary.transfersActive,
      payoutVerified: summary.payoutVerified,
      payoutsEnabled: summary.payoutsEnabled,
      detailsSubmitted: summary.detailsSubmitted,
      chargesEnabled: summary.chargesEnabled,
      requirementsDue: summary.requirementsDue,
    };
  } catch {
    return {
      stripeAccountId: candidateAcctId,
      transfersActive: false,
      payoutVerified: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      chargesEnabled: false,
      requirementsDue: [],
    };
  }
}

export async function broadcastEscrowRealtimeEvent(
  event: string,
  payload: Record<string, any>
): Promise<void> {
  try {
    const supabaseUrl = normalizeSupabaseBaseUrl(
      process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL
    );
    const serviceKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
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
            event,
            payload,
          },
        ],
      }),
      signal:
        typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
          ? AbortSignal.timeout(2500)
          : undefined,
    });
  } catch {
    // Non-blocking best-effort broadcast alongside Postgres Changes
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
  makerPayoutAmount?: number;
  transferGroup?: string;
  escrowRoomId?: string;
  shippingStatus?: CanonicalShippingStatus;
}): Promise<void> {
  await broadcastEscrowRealtimeEvent('escrow_payment_completed', payload);
}

export function buildOrderTransferGroup(orderId: string): string {
  return `ESCROW_ORDER_${String(orderId || '').trim()}`;
}

export interface EscrowFinancialSplit {
  manufacturingEur: number;
  shippingEur: number;
  stripeFeeEur: number;
  platformFeeRate: number;
  platformFeeCents: number;
  platformFeeEur: number;
  makerPayoutCents: number;
  makerPayoutEur: number;
}

/**
 * Computes canonical Separate-Charges-and-Transfers split:
 * - PrintForge collects total (manufacturing + Packlink shipping + Stripe fee) on platform account.
 * - Platform retains tiered commission on manufacturing + shipping/processing allocations.
 * - Maker receives net `makerPayoutCents` (`maker_payout_amount` in EUR) strictly after delivery.
 */
export function computeEscrowFinancialSplit(params: {
  manufacturingEur?: number | null;
  shippingEur?: number | null;
  stripeFeeEur?: number | null;
  grossPaidCents?: number | null;
  overrideMakerPayoutEur?: number | null;
}): EscrowFinancialSplit {
  const shipEur = Math.max(0, Number(params.shippingEur || 0) || 0);
  const feeEur = Math.max(0, Number(params.stripeFeeEur || 0) || 0);
  const grossCents =
    params.grossPaidCents && Number.isFinite(Number(params.grossPaidCents)) && Number(params.grossPaidCents) > 0
      ? Math.round(Number(params.grossPaidCents))
      : 0;

  let mfgEur = Math.max(0, Number(params.manufacturingEur || 0) || 0);
  if (mfgEur <= 0 && grossCents > 0) {
    const inferredMfgCents = Math.max(
      0,
      grossCents - Math.round(shipEur * 100) - Math.round(feeEur * 100)
    );
    mfgEur = Number(((inferredMfgCents > 0 ? inferredMfgCents : grossCents) / 100).toFixed(2));
  }

  const mfgCents = Math.round(mfgEur * 100);
  const platformFeeRate = calculatePlatformFeeRate(mfgEur);

  let platformFeeCents = Math.round(mfgCents * platformFeeRate);
  let makerPayoutCents = Math.max(0, mfgCents - platformFeeCents);

  if (
    params.overrideMakerPayoutEur !== undefined &&
    params.overrideMakerPayoutEur !== null &&
    Number(params.overrideMakerPayoutEur) > 0
  ) {
    const overrideCents = Math.round(Number(params.overrideMakerPayoutEur) * 100);
    if (overrideCents > 0) {
      makerPayoutCents = mfgCents > 0 ? Math.min(overrideCents, mfgCents) : overrideCents;
      platformFeeCents = Math.max(0, mfgCents - makerPayoutCents);
    }
  }

  if (grossCents > 0 && makerPayoutCents > grossCents) {
    makerPayoutCents = grossCents;
  }

  return {
    manufacturingEur: Number((mfgCents / 100).toFixed(2)),
    shippingEur: Number(shipEur.toFixed(2)),
    stripeFeeEur: Number(feeEur.toFixed(2)),
    platformFeeRate,
    platformFeeCents,
    platformFeeEur: Number((platformFeeCents / 100).toFixed(2)),
    makerPayoutCents,
    makerPayoutEur: Number((makerPayoutCents / 100).toFixed(2)),
  };
}

export type CanonicalShippingStatus =
  | 'pending'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'disputed';

export function extractEscrowShippingAndDisputeState(row: Record<string, any> | null | undefined): {
  isDisputed: boolean;
  isEscrowPaid: boolean;
  isReleased: boolean;
  shippingStatus: CanonicalShippingStatus;
  stripeTransferId: string | null;
  releasedAt: string | null;
  stripePaymentIntentId: string | null;
  transferGroup: string;
  escrowRoomId: string;
  meta: Record<string, any>;
} {
  const safeRow = row || {};
  const meta = parseBroadcastNotes(safeRow.notes).meta || {};
  const stUpper = String(safeRow.status || '').toUpperCase().trim();
  const stLower = stUpper.toLowerCase();
  const rawShipLower = String(
    safeRow.shipping_status || meta.shippingStatus || ''
  )
    .toLowerCase()
    .trim();

  const isDisputed = Boolean(
    stLower === 'disputed' ||
      stUpper.includes('DISPUT') ||
      stUpper.includes('CONTESTAZION') ||
      stUpper.includes('ARBITRAT') ||
      rawShipLower === 'disputed' ||
      meta.isDisputed === true ||
      meta.shippingStatus === 'disputed' ||
      meta.paymentStatus === 'disputed' ||
      safeRow.disputed_at
  );

  const isRefunded = Boolean(
    safeRow.payment_status === 'refunded' ||
      meta.paymentStatus === 'refunded' ||
      stUpper.includes('RIMBORSAT')
  );

  const stripeTransferId =
    (typeof safeRow.stripe_transfer_id === 'string' && safeRow.stripe_transfer_id.trim()) ||
    (typeof meta.stripeTransferId === 'string' && meta.stripeTransferId.trim()) ||
    null;

  const releasedAt =
    (typeof safeRow.released_at === 'string' && safeRow.released_at.trim()) ||
    (typeof meta.releasedAt === 'string' && meta.releasedAt.trim()) ||
    (typeof meta.escrowReleasedAt === 'string' && meta.escrowReleasedAt.trim()) ||
    null;

  const stripePaymentIntentId =
    (typeof safeRow.stripe_payment_intent_id === 'string' && safeRow.stripe_payment_intent_id.trim()) ||
    (typeof meta.stripePaymentIntentId === 'string' && meta.stripePaymentIntentId.trim()) ||
    null;

  const isEscrowPaid =
    !isRefunded &&
    Boolean(
      safeRow.escrow_paid === true ||
        safeRow.payment_status === 'paid_in_escrow' ||
        safeRow.payment_status === 'released_to_maker' ||
        stLower === 'escrow_paid' ||
        meta.escrowPaid === true ||
        meta.paymentStatus === 'paid_in_escrow' ||
        meta.paymentStatus === 'released_to_maker' ||
        stUpper.includes('PAGATA IN ESCROW') ||
        (stripePaymentIntentId && stripePaymentIntentId.startsWith('pi_'))
    );

  let shippingStatus: CanonicalShippingStatus = 'pending';
  if (isDisputed) {
    shippingStatus = 'disputed';
  } else if (
    rawShipLower === 'delivered' ||
    meta.isDelivered === true ||
    stLower === 'completed' ||
    stUpper.includes('CONSEGNAT') ||
    stUpper === 'COMPLETATO' ||
    stUpper.includes('COMPLETAT') ||
    stUpper.includes('SVINCOLAT')
  ) {
    shippingStatus = 'delivered';
  } else if (rawShipLower === 'out_for_delivery' || stUpper.includes('IN CONSEGNA')) {
    shippingStatus = 'out_for_delivery';
  } else if (
    rawShipLower === 'in_transit' ||
    meta.isShipped === true ||
    stUpper.includes('SPEDIT') ||
    stUpper.includes('TRANSIT')
  ) {
    shippingStatus = 'in_transit';
  }

  const orderId = String(safeRow.id || safeRow.request_id || '').trim();
  const transferGroup =
    (typeof safeRow.transfer_group === 'string' && safeRow.transfer_group.trim()) ||
    (typeof meta.transferGroup === 'string' && meta.transferGroup.trim()) ||
    (orderId ? buildOrderTransferGroup(orderId) : '');
  const escrowRoomId =
    (typeof safeRow.escrow_room_id === 'string' && safeRow.escrow_room_id.trim()) ||
    (typeof meta.escrowRoomId === 'string' && meta.escrowRoomId.trim()) ||
    orderId;

  return {
    isDisputed,
    isEscrowPaid,
    isReleased: Boolean(stripeTransferId),
    shippingStatus,
    stripeTransferId,
    releasedAt,
    stripePaymentIntentId,
    transferGroup,
    escrowRoomId,
    meta,
  };
}

function extractMissingSchemaColumn(err: any): string | null {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (
    code !== 'PGRST204' &&
    code !== '42703' &&
    !msg.includes('Could not find the') &&
    !msg.includes('does not exist')
  ) {
    return null;
  }
  const pgrstMatch = msg.match(/Could not find the ['"]([a-zA-Z0-9_]+)['"] column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column\s+["']?([a-zA-Z0-9_]+)["']?\s+(?:of relation|does not exist)/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

/**
 * Updates `broadcast_requests` (or `orders`) safely, iteratively stripping optional columns
 * that may not exist on unmigrated databases without ever losing `notes` metadata.
 */
export async function updateOrderRowResilient(params: {
  table?: 'broadcast_requests' | 'orders';
  orderId: string;
  payload: Record<string, any>;
  requireNullStripeTransferId?: boolean;
}): Promise<{ data: any | null; error: any | null }> {
  const table = params.table || 'broadcast_requests';
  const candidate = { ...params.payload };

  for (let attempt = 0; attempt < 14; attempt++) {
    let query = supabaseAdmin
      .from(table)
      .update(candidate)
      .eq('id', params.orderId);

    if (
      params.requireNullStripeTransferId &&
      Object.prototype.hasOwnProperty.call(candidate, 'stripe_transfer_id')
    ) {
      // No-op here: handled explicitly by caller or below when column exists
    }

    const { data, error } = await query.select('*').maybeSingle();
    if (!error) {
      return { data: data || null, error: null };
    }

    const missingCol = extractMissingSchemaColumn(error);
    if (missingCol && Object.prototype.hasOwnProperty.call(candidate, missingCol)) {
      delete candidate[missingCol];
      continue;
    }

    return { data: null, error };
  }

  return { data: null, error: { message: 'Max schema fallback retries exceeded.' } };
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
  makerPayoutAmount?: number | null;
  transferGroup?: string | null;
  escrowRoomId?: string | null;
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
  const existingState = extractEscrowShippingAndDisputeState(row);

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

  const split = computeEscrowFinancialSplit({
    manufacturingEur: mfgEur > 0 ? mfgEur : null,
    shippingEur: shipEur,
    stripeFeeEur: feeEur,
    grossPaidCents:
      params.amountTotalCents && params.amountTotalCents > 0
        ? params.amountTotalCents
        : Math.round(paidTotalEur * 100),
    overrideMakerPayoutEur:
      params.makerPayoutAmount && params.makerPayoutAmount > 0
        ? params.makerPayoutAmount
        : row.maker_payout_amount > 0
        ? Number(row.maker_payout_amount)
        : existingMeta.makerPayoutAmount > 0
        ? Number(existingMeta.makerPayoutAmount)
        : existingMeta.pendingMakerPayoutEur > 0
        ? Number(existingMeta.pendingMakerPayoutEur)
        : null,
  });

  const transferGroup =
    (typeof params.transferGroup === 'string' && params.transferGroup.trim()) ||
    existingState.transferGroup ||
    buildOrderTransferGroup(orderId);
  const escrowRoomId =
    (typeof params.escrowRoomId === 'string' && params.escrowRoomId.trim()) ||
    existingState.escrowRoomId ||
    orderId;
  const effectivePaymentIntentId =
    params.paymentIntentId ||
    existingState.stripePaymentIntentId ||
    undefined;

  const effectiveMakerName =
    row.maker_name || existingMeta.makerName || params.makerName || undefined;
  const effectiveMakerEmail =
    existingMeta.makerEmail || params.makerEmail || undefined;
  const effectiveMakerUserId =
    row.maker_id || existingMeta.maker_id || existingMeta.makerUserId || params.makerUserId || undefined;
  const paidAtIso = existingMeta.paidAt || row.paid_at || new Date().toISOString();

  // Preserve higher-order states (disputed, completed/released, in_transit) if webhook runs out-of-order
  const preservedStatus = existingState.isDisputed
    ? row.status || 'disputed'
    : existingState.isReleased || String(row.status || '').toLowerCase() === 'completed'
    ? row.status || 'completed'
    : existingState.shippingStatus === 'in_transit' || existingState.shippingStatus === 'out_for_delivery'
    ? row.status || 'Spedito (In transito al corriere)'
    : 'PAGATA IN ESCROW';

  const resolvedPaymentStatus = existingState.isReleased
    ? 'released_to_maker'
    : existingState.isDisputed
    ? 'disputed'
    : 'paid_in_escrow';

  const mergedNotes = serializeMergedBroadcastNotes(row.notes, {
    requestId: row.request_id || row.id,
    escrowRoomId,
    transferGroup,
    isAccepted: existingState.isReleased ? false : true,
    escrowPaid: true,
    paymentStatus: resolvedPaymentStatus,
    shippingStatus: existingState.shippingStatus,
    paidAt: paidAtIso,
    stripeCheckoutSessionId:
      params.sessionId || existingMeta.stripeCheckoutSessionId || undefined,
    stripePaymentIntentId: effectivePaymentIntentId,
    paymentMethod:
      params.paymentMethod || existingMeta.paymentMethod || 'stripe_card',
    manufacturingEur:
      split.manufacturingEur > 0 ? split.manufacturingEur : existingMeta.manufacturingEur,
    shippingEur: split.shippingEur,
    stripeFeeEur: split.stripeFeeEur,
    platformFeeRate: split.platformFeeRate,
    platformFeeEur: split.platformFeeEur,
    makerPayoutAmount: split.makerPayoutEur,
    makerPayoutCents: split.makerPayoutCents,
    totalPaidEur:
      paidTotalEur > 0 ? Number(paidTotalEur.toFixed(2)) : undefined,
    makerName: effectiveMakerName,
    makerEmail: effectiveMakerEmail,
    makerUserId: effectiveMakerUserId,
    maker_id: isUuid(effectiveMakerUserId) ? effectiveMakerUserId : undefined,
  });

  const updatePayload: Record<string, any> = {
    status: preservedStatus,
    notes: mergedNotes,
    escrow_paid: true,
    payment_status: resolvedPaymentStatus,
    paid_at: paidAtIso,
    escrow_room_id: escrowRoomId,
    transfer_group: transferGroup,
    maker_payout_amount: split.makerPayoutEur,
    shipping_status: existingState.shippingStatus,
  };

  if (effectivePaymentIntentId) {
    updatePayload.stripe_payment_intent_id = effectivePaymentIntentId;
  }
  if (effectiveMakerName && !row.maker_name) {
    updatePayload.maker_name = effectiveMakerName;
  }
  if (isUuid(effectiveMakerUserId) && !row.maker_id) {
    updatePayload.maker_id = effectiveMakerUserId;
  }
  if (split.manufacturingEur > 0) {
    updatePayload.budget = '€ ' + split.manufacturingEur.toFixed(2).replace('.', ',');
  }

  const { data: updatedRow, error: updateErr } = await updateOrderRowResilient({
    table: 'broadcast_requests',
    orderId,
    payload: updatePayload,
  });

  if (updateErr) {
    return { found: true, updated: false, error: updateErr.message };
  }

  await broadcastEscrowPaidRealtime({
    rfpId: orderId,
    paymentIntentId: effectivePaymentIntentId || null,
    amountTotalCents: params.amountTotalCents || null,
    paidAt: paidAtIso,
    makerName: effectiveMakerName || '',
    makerEmail: effectiveMakerEmail || '',
    makerUserId: effectiveMakerUserId ? String(effectiveMakerUserId) : '',
    clientId: String(row.client_id || existingMeta.client_id || existingMeta.userId || ''),
    clientEmail: String(row.client_email || existingMeta.clientEmail || params.clientEmail || ''),
    manufacturingEur: split.manufacturingEur > 0 ? split.manufacturingEur : undefined,
    shippingEur: split.shippingEur,
    makerPayoutAmount: split.makerPayoutEur,
    transferGroup,
    escrowRoomId,
    shippingStatus: existingState.shippingStatus,
  });

  if (updatedRow) {
    try {
      const { triggerIdempotentEscrowPaidEmails } = await import('@/lib/email/notifications');
      await triggerIdempotentEscrowPaidEmails({
        orderId,
        updatedRow,
        fallbackClientEmail: params.clientEmail || null,
        fallbackMakerEmail: effectiveMakerEmail || null,
      });
    } catch (emailErr) {
      console.error('[Escrow Paid Email Hook]', emailErr);
    }
  }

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
