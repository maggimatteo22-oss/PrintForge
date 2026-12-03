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
