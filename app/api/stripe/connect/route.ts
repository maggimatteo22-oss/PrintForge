import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe/stripeClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  authenticateSupabaseRequest,
  createUserScopedSupabaseClient,
} from '@/lib/supabase/serverAuth';
import {
  isValidLiveStripeAccountId,
  parseBroadcastNotes,
  persistCreatorStripeConnectState,
  toProfileRowId,
} from '@/lib/stripe/escrowState';
import {
  createConnectedAccountLinkUnified,
  createConnectedAccountV2,
  formatFriendlyStripeConnectError,
  retrieveConnectedAccountUnified,
} from '@/lib/stripe/accountsV2';
import {
  validateAccountHolderCoherent,
  validateIbanStrict,
} from '@/lib/stripe/ibanValidator';

function normalizeStripeReturnOrigin(rawOrigin: string): string {
  const cleaned = rawOrigin.replace(/\/$/, '');
  const isLiveKey = String(process.env.STRIPE_SECRET_KEY || '').trim().startsWith('sk_live_');
  if (isLiveKey && /^http:\/\//i.test(cleaned) && !/^http:\/\/localhost(?::\d+)?$/i.test(cleaned)) {
    return cleaned.replace(/^http:\/\//i, 'https://');
  }
  return cleaned;
}

function resolveOrigin(req: NextRequest, returnOrigin?: unknown): string {
  if (typeof returnOrigin === 'string' && returnOrigin.trim()) {
    try {
      const parsed = new URL(returnOrigin.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return normalizeStripeReturnOrigin(parsed.origin);
      }
    } catch {
      // Ignore malformed origin
    }
  }
  const headerOrigin = req.headers.get('origin');
  if (headerOrigin && /^https?:\/\//i.test(headerOrigin)) {
    return normalizeStripeReturnOrigin(headerOrigin);
  }
  const forwardedHost = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (forwardedHost && !forwardedHost.includes(' ')) {
    const proto = req.headers.get('x-forwarded-proto') || (forwardedHost.startsWith('localhost') ? 'http' : 'https');
    return normalizeStripeReturnOrigin(`${proto}://${forwardedHost}`);
  }
  const envUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return normalizeStripeReturnOrigin(envUrl);
  }
  return 'http://localhost:3000';
}

function splitFirstLastName(fullName: string, email: string): { first_name: string; last_name: string } {
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return {
      first_name: parts[0],
      last_name: parts.slice(1).join(' '),
    };
  }
  const fallback = email.split('@')[0] || 'Maker';
  return {
    first_name: parts[0] || fallback,
    last_name: parts[0] || 'PrintForge',
  };
}

async function loadExistingCreatorContext(userId: string, email: string, userToken?: string | null) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) {
    return { existingMeta: {}, existingAccountId: null };
  }
  try {
    const hasServiceKey = Boolean(
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
        !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder-service-key')
    );
    const db = hasServiceKey
      ? supabaseAdmin
      : createUserScopedSupabaseClient(userToken) || supabaseAdmin;

    const profileId = toProfileRowId(cleanEmail);
    const { data: userProf, error: profErr } = await db
      .from('broadcast_requests')
      .select('notes')
      .eq('id', profileId)
      .maybeSingle();

    if (profErr) {
      console.warn('[Stripe Connect] Query contesto creator non bloccante:', profErr.message);
      return { existingMeta: {}, existingAccountId: null };
    }

    const existingMeta = userProf?.notes ? parseBroadcastNotes(userProf.notes).meta : {};
    const existingAccountId =
      (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) && existingMeta.stripeAccountId.trim()) ||
      (isValidLiveStripeAccountId(existingMeta?.payoutConfig?.stripeAccountId) &&
        existingMeta.payoutConfig.stripeAccountId.trim()) ||
      null;

    return { existingMeta, existingAccountId };
  } catch (ctxErr: any) {
    console.warn('[Stripe Connect] Eccezione loadExistingCreatorContext non bloccante:', ctxErr?.message || ctxErr);
    return { existingMeta: {}, existingAccountId: null };
  }
}

/**
 * GET /api/stripe/connect
 * Retrieves live KYC and bank verification status from Stripe Connect for the authenticated creator
 * and synchronizes `payout_verified` + `payouts_enabled` to Supabase.
 */
export async function GET(req: NextRequest) {
  try {
    const stripeSecret = String(process.env.STRIPE_SECRET_KEY || '').trim();
    if (!stripeSecret || stripeSecret.includes('placeholder')) {
      return NextResponse.json(
        {
          error: 'STRIPE_SECRET_KEY non configurata sul server.',
          code: 'stripe_config_missing',
        },
        { status: 503 }
      );
    }

    const headerFallbackToken = req.headers.get('x-supabase-auth') || undefined;
    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: headerFallbackToken,
      missingTokenMessage: 'Autenticazione richiesta per verificare lo stato Stripe Connect.',
    });
    if (!authRes.user || authRes.error) {
      const safeAuthStatus =
        authRes.status && authRes.status >= 400 && authRes.status < 500 ? authRes.status : 401;
      return NextResponse.json(
        {
          error: authRes.error || 'Autenticazione richiesta per verificare lo stato Stripe Connect.',
          code: authRes.code || 'auth_required',
        },
        { status: safeAuthStatus }
      );
    }

    const user = authRes.user;
    const email = String(user.email || (user.user_metadata as any)?.email || '')
      .toLowerCase()
      .trim();
    if (!email) {
      return NextResponse.json(
        {
          error: 'Account autenticato privo di email valida. Rieffettua il login.',
          code: 'email_required',
        },
        { status: 401 }
      );
    }

    const { existingAccountId, existingMeta } = await loadExistingCreatorContext(
      user.id,
      email,
      authRes.accessToken
    );
    const requestedAcct = req.nextUrl.searchParams.get('account_id');
    const accountId =
      requestedAcct && isValidLiveStripeAccountId(requestedAcct)
        ? existingAccountId && existingAccountId !== requestedAcct.trim()
          ? existingAccountId
          : requestedAcct.trim()
        : existingAccountId;

    if (!accountId) {
      return NextResponse.json({
        success: true,
        connected: false,
        accountId: null,
        payout_verified: false,
        payouts_enabled: false,
        charges_enabled: false,
        details_submitted: false,
        transfers_active: false,
        requirements_due: [],
        payoutConfig: existingMeta?.payoutConfig || null,
      });
    }

    const unified = await retrieveConnectedAccountUnified(accountId, stripe);
    const summary = unified.summary;

    try {
      await persistCreatorStripeConnectState({
        stripeAccountId: unified.accountId,
        userId: user.id,
        email,
        userAccessToken: authRes.accessToken,
        summary,
      });
    } catch (persistErr: any) {
      console.warn('[Stripe Connect GET] Persistenza non bloccante:', persistErr?.message || persistErr);
    }

    const isFullyVerified = Boolean(
      summary.payoutVerified &&
        summary.payoutsEnabled &&
        summary.detailsSubmitted &&
        summary.transfersActive
    );

    return NextResponse.json({
      success: true,
      connected: true,
      accountId: unified.accountId,
      stripe_onboarding_completed: isFullyVerified,
      payout_verified: isFullyVerified,
      payouts_enabled: summary.payoutsEnabled,
      charges_enabled: summary.chargesEnabled,
      details_submitted: summary.detailsSubmitted,
      transfers_active: summary.transfersActive,
      requirements_due: summary.requirementsDue,
      disabled_reason: summary.disabledReason,
      external_account_last4: summary.externalAccountLast4,
      bank_name: summary.bankName,
    });
  } catch (error: any) {
    console.error('[Stripe Connect GET] Errore:', error);
    const friendly = formatFriendlyStripeConnectError(error);
    return NextResponse.json(
      { error: friendly.message, code: friendly.code },
      { status: friendly.status }
    );
  }
}

/**
 * POST /api/stripe/connect
 * 1. Validates IBAN with strict ISO 13616 MOD-97 + country length + BBAN/CIN check BEFORE saving anything.
 * 2. Validates account holder ("Nome e Cognome / Ragione Sociale") against authenticated creator identity.
 * 3. Creates or updates Stripe Connect Express account & returns official onboarding / dashboard link.
 * 4. Keeps `payout_verified = false` until Stripe confirms `payouts_enabled` + `details_submitted`.
 */
export async function POST(req: NextRequest) {
  try {
    const stripeSecret = String(process.env.STRIPE_SECRET_KEY || '').trim();
    if (!stripeSecret || stripeSecret.includes('placeholder')) {
      return NextResponse.json(
        {
          error: 'STRIPE_SECRET_KEY non configurata sul server.',
          code: 'stripe_config_missing',
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const headerFallbackToken = req.headers.get('x-supabase-auth') || undefined;
    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken || headerFallbackToken,
      missingTokenMessage:
        'Devi effettuare il login prima di collegare il tuo account Stripe Connect.',
    });
    if (!authRes.user || authRes.error) {
      const safeAuthStatus =
        authRes.status && authRes.status >= 400 && authRes.status < 500 ? authRes.status : 401;
      return NextResponse.json(
        {
          error:
            authRes.error ||
            'Devi effettuare il login prima di collegare il tuo account Stripe Connect.',
          code: authRes.code || 'auth_required',
        },
        { status: safeAuthStatus }
      );
    }

    const user = authRes.user;
    const email = String(
      user.email || (user.user_metadata as any)?.email || body?.userEmail || ''
    )
      .toLowerCase()
      .trim();
    if (!email) {
      return NextResponse.json(
        {
          error: 'Account autenticato privo di email valida. Rieffettua il login.',
          code: 'email_required',
        },
        { status: 401 }
      );
    }
    const { existingMeta, existingAccountId } = await loadExistingCreatorContext(
      user.id,
      email,
      authRes.accessToken
    );

    const action = String(body?.action || 'onboarding_link').trim();
    const ibanInput = body?.iban ?? existingMeta?.payoutConfig?.iban ?? '';
    const accountHolderInput =
      body?.accountHolder ??
      existingMeta?.payoutConfig?.accountHolder ??
      '';
    const fiscalCodeInput =
      body?.fiscalCode !== undefined
        ? String(body.fiscalCode || '').toUpperCase().trim() || null
        : existingMeta?.payoutConfig?.fiscalCode || null;
    const vatNumberInput =
      body?.vatNumber !== undefined
        ? String(body.vatNumber || '').toUpperCase().trim() || null
        : existingMeta?.payoutConfig?.vatNumber || null;
    const taxIdInput =
      body?.taxId !== undefined
        ? String(body.taxId || '').toUpperCase().trim() || null
        : [fiscalCodeInput, vatNumberInput].filter(Boolean).join(' / ') ||
          existingMeta?.payoutConfig?.taxId ||
          null;

    const businessType: 'individual' | 'business' =
      body?.businessType === 'business' ||
      existingMeta?.creatorData?.profileType === 'business'
        ? 'business'
        : 'individual';

    // Step 1: Strict ISO 13616 MOD-97 + BBAN/CIN validation BEFORE saving anything
    const ibanResult = validateIbanStrict(ibanInput);
    if (!ibanResult.valid) {
      return NextResponse.json(
        {
          error: ibanResult.errorMessage || 'Codice IBAN non valido.',
          code: ibanResult.errorCode || 'invalid_iban',
        },
        { status: 400 }
      );
    }

    // Step 2: Validate coherent formal account holder ("Nome e Cognome / Ragione Sociale")
    const holderResult = validateAccountHolderCoherent({
      accountHolder: accountHolderInput,
    });

    if (!holderResult.valid) {
      return NextResponse.json(
        {
          error: holderResult.errorMessage || 'Intestatario del conto non valido.',
          code: holderResult.errorCode || 'invalid_account_holder',
        },
        { status: 400 }
      );
    }

    // Step 3: Retrieve existing connected account or create a new Stripe Connect Accounts v2 account
    // (removing legacy `type: 'express'` and setting `losses_collector: 'stripe'`)
    let accountId = existingAccountId;
    let unifiedAccount: Awaited<ReturnType<typeof retrieveConnectedAccountUnified>> | null = null;
    let v2AccountForLink: any = null;

    if (accountId) {
      try {
        unifiedAccount = await retrieveConnectedAccountUnified(accountId, stripe);
        v2AccountForLink = unifiedAccount.v2Account;
      } catch {
        accountId = null;
        unifiedAccount = null;
        v2AccountForLink = null;
      }
    }

    if (!accountId || !unifiedAccount) {
      const nameParts = splitFirstLastName(holderResult.normalizedHolder, email);
      const created = await createConnectedAccountV2({
        stripe,
        email,
        displayName: holderResult.normalizedHolder,
        firstName: nameParts.first_name,
        lastName: nameParts.last_name,
        businessType: businessType === 'business' ? 'business' : 'individual',
        ibanCountry: ibanResult.country,
        metadata: {
          makerId: user.id,
          email,
          accountHolder: holderResult.normalizedHolder,
          declaredIbanCountry: ibanResult.country,
          declaredIbanLast4: ibanResult.normalized.slice(-4),
        },
      });
      accountId = created.accountId;
      v2AccountForLink = created.v2Account;
      unifiedAccount = await retrieveConnectedAccountUnified(accountId, stripe);
    }

    const summary = unifiedAccount.summary;

    let persistWarning: string | null = null;
    try {
      const persistRes = await persistCreatorStripeConnectState({
        stripeAccountId: accountId,
        userId: user.id,
        email,
        userAccessToken: authRes.accessToken,
        summary,
        accountHolder: holderResult.normalizedHolder,
        ibanNormalized: ibanResult.normalized,
        ibanFormatted: ibanResult.formatted,
        ibanMasked: ibanResult.masked,
        ibanCountry: ibanResult.country,
        fiscalCode: fiscalCodeInput,
        vatNumber: vatNumberInput,
        taxId: taxIdInput,
      });
      if (persistRes?.dbError) {
        persistWarning = persistRes.dbError;
        console.warn('[Stripe Connect POST] Persistenza Supabase non bloccante:', persistRes.dbError);
      }
    } catch (persistErr: any) {
      persistWarning = persistErr?.message || 'Persistenza Supabase non riuscita';
      console.warn('[Stripe Connect POST] Eccezione persistenza non bloccante:', persistWarning);
    }

    const isFullyVerified = Boolean(
      summary.payoutVerified &&
        summary.payoutsEnabled &&
        summary.detailsSubmitted &&
        summary.transfersActive
    );

    // Step 4: Generate official Stripe-hosted onboarding / dashboard link (Accounts v2 compatible)
    const origin = resolveOrigin(req, body?.returnOrigin);
    const linkResult = await createConnectedAccountLinkUnified({
      stripe,
      accountId,
      action: action === 'dashboard_link' && isFullyVerified ? 'dashboard_link' : 'onboarding_link',
      origin,
      v2Account: v2AccountForLink || unifiedAccount.v2Account,
    });
    const url = linkResult.url;
    const linkType = linkResult.linkType;
    if (!url || !/^https?:\/\//i.test(url)) {
      return NextResponse.json(
        {
          error: 'Stripe Connect non ha restituito un link di verifica valido.',
          code: 'stripe_link_missing',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      url,
      linkType,
      accountId,
      stripe_onboarding_completed: isFullyVerified,
      payout_verified: isFullyVerified,
      payouts_enabled: summary.payoutsEnabled,
      charges_enabled: summary.chargesEnabled,
      details_submitted: summary.detailsSubmitted,
      transfers_active: summary.transfersActive,
      requirements_due: summary.requirementsDue,
      ibanMasked: ibanResult.masked,
      accountHolder: holderResult.normalizedHolder,
      ...(persistWarning ? { dbWarning: persistWarning } : {}),
    });
  } catch (error: any) {
    console.error('[Stripe Connect POST] Errore:', error);
    const friendly = formatFriendlyStripeConnectError(error);
    return NextResponse.json(
      {
        error: friendly.message,
        code: friendly.code,
      },
      { status: friendly.status }
    );
  }
}
