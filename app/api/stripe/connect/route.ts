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
  summarizeStripeConnectAccount,
  toProfileRowId,
} from '@/lib/stripe/escrowState';
import {
  validateAccountHolderMatchesCreator,
  validateIbanStrict,
} from '@/lib/stripe/ibanValidator';

function resolveOrigin(req: NextRequest, returnOrigin?: unknown): string {
  if (typeof returnOrigin === 'string' && returnOrigin.trim()) {
    try {
      const parsed = new URL(returnOrigin.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin.replace(/\/$/, '');
      }
    } catch {
      // Ignore malformed origin
    }
  }
  const headerOrigin = req.headers.get('origin');
  if (headerOrigin && /^https?:\/\//i.test(headerOrigin)) {
    return headerOrigin.replace(/\/$/, '');
  }
  const envUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/$/, '');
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
  const cleanEmail = email.toLowerCase().trim();
  const hasServiceKey = Boolean(
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
      !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder-service-key')
  );
  const db = hasServiceKey
    ? supabaseAdmin
    : createUserScopedSupabaseClient(userToken) || supabaseAdmin;
  let profileRow: any = null;
  try {
    const { data } = await db
      .from('profiles')
      .select('id, full_name, email, stripe_account_id, payout_verified, stripe_payouts_enabled, stripe_charges_enabled, stripe_details_submitted')
      .eq('id', userId)
      .maybeSingle();
    profileRow = data;
  } catch {
    // profiles table may not exist or lack columns yet
    try {
      const { data } = await db
        .from('profiles')
        .select('id, full_name, email, stripe_account_id')
        .eq('id', userId)
        .maybeSingle();
      profileRow = data;
    } catch {
      // ignore
    }
  }

  const profileId = toProfileRowId(cleanEmail);
  const { data: userProf } = await db
    .from('broadcast_requests')
    .select('notes')
    .eq('id', profileId)
    .maybeSingle();

  const existingMeta = userProf?.notes ? parseBroadcastNotes(userProf.notes).meta : {};
  const existingAccountId =
    (isValidLiveStripeAccountId(profileRow?.stripe_account_id) && profileRow.stripe_account_id.trim()) ||
    (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) && existingMeta.stripeAccountId.trim()) ||
    (isValidLiveStripeAccountId(existingMeta?.payoutConfig?.stripeAccountId) &&
      existingMeta.payoutConfig.stripeAccountId.trim()) ||
    null;

  return { profileRow, existingMeta, existingAccountId };
}

/**
 * GET /api/stripe/connect
 * Retrieves live KYC and bank verification status from Stripe Connect for the authenticated creator
 * and synchronizes `payout_verified` + `payouts_enabled` to Supabase.
 */
export async function GET(req: NextRequest) {
  try {
    const authRes = await authenticateSupabaseRequest(req, {
      missingTokenMessage: 'Autenticazione richiesta per verificare lo stato Stripe Connect.',
    });
    if (!authRes.user || authRes.error) {
      return NextResponse.json(
        { error: authRes.error, code: authRes.code },
        { status: authRes.status }
      );
    }

    const user = authRes.user;
    const email = user.email!.toLowerCase().trim();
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

    const account = await stripe.accounts.retrieve(accountId, {
      expand: ['external_accounts'],
    });
    const summary = summarizeStripeConnectAccount(account);

    await persistCreatorStripeConnectState({
      stripeAccountId: account.id,
      userId: user.id,
      email,
      userAccessToken: authRes.accessToken,
      summary,
    });

    return NextResponse.json({
      success: true,
      connected: true,
      accountId: account.id,
      payout_verified: summary.payoutVerified,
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
    return NextResponse.json(
      { error: error?.message || 'Errore verifica stato Stripe Connect.' },
      { status: 500 }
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
    const body = await req.json().catch(() => ({}));
    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage: 'Autenticazione richiesta per collegare o verificare il conto bancario.',
    });
    if (!authRes.user || authRes.error) {
      return NextResponse.json(
        { error: authRes.error, code: authRes.code },
        { status: authRes.status }
      );
    }

    const user = authRes.user;
    const email = user.email!.toLowerCase().trim();
    const { profileRow, existingMeta, existingAccountId } = await loadExistingCreatorContext(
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
    const taxIdInput =
      body?.taxId !== undefined
        ? String(body.taxId || '').toUpperCase().trim() || null
        : existingMeta?.payoutConfig?.taxId || null;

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

    // Step 2: Mandatory account holder match against registered Creator identity (server-trusted sources)
    const registeredFullName =
      profileRow?.full_name ||
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      existingMeta?.name ||
      '';
    const holderResult = validateAccountHolderMatchesCreator({
      accountHolder: accountHolderInput,
      registeredFullName,
      registeredEmail: email,
      registeredBusinessName: body?.businessName || existingMeta?.creatorData?.businessName,
      creatorData: existingMeta?.creatorData || null,
    });

    if (!holderResult.valid) {
      return NextResponse.json(
        {
          error: holderResult.errorMessage || 'Intestatario del conto non valido o intestato a terzi.',
          code: holderResult.errorCode || 'holder_mismatch',
        },
        { status: 400 }
      );
    }

    // Step 3: Save sanitized unverified bank reference before contacting Stripe (never mark payout_verified = true here!)
    let accountId = existingAccountId;
    let stripeAccount: any = null;

    if (accountId) {
      try {
        stripeAccount = await stripe.accounts.retrieve(accountId, {
          expand: ['external_accounts'],
        });
      } catch {
        accountId = null;
        stripeAccount = null;
      }
    }

    if (!accountId || !stripeAccount) {
      const nameParts = splitFirstLastName(holderResult.normalizedHolder, email);
      stripeAccount = await stripe.accounts.create({
        type: 'express',
        // Platform country is IT; Italian Express accounts can receive payouts to any Euro SEPA IBAN (e.g. IT, DE, LT)
        country: 'IT',
        email,
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        business_type: businessType === 'business' ? 'company' : 'individual',
        ...(businessType === 'business'
          ? {
              company: {
                name: holderResult.normalizedHolder,
                ...(taxIdInput ? { tax_id: taxIdInput } : {}),
              },
              business_profile: { name: holderResult.normalizedHolder },
            }
          : {
              individual: {
                first_name: nameParts.first_name,
                last_name: nameParts.last_name,
                email,
              },
              business_profile: { name: holderResult.normalizedHolder },
            }),
        metadata: {
          makerId: user.id,
          email,
          accountHolder: holderResult.normalizedHolder,
          declaredIbanCountry: ibanResult.country,
          declaredIbanLast4: ibanResult.normalized.slice(-4),
        },
      });
      accountId = stripeAccount.id;
    }

    const summary = summarizeStripeConnectAccount(stripeAccount);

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
      taxId: taxIdInput,
    });
    if (persistRes.dbError) {
      return NextResponse.json(
        {
          error: `Errore salvataggio coordinate su Supabase: ${persistRes.dbError}`,
          code: 'database_error',
        },
        { status: 500 }
      );
    }

    // Step 4: Generate official Stripe-hosted onboarding / verification link
    const origin = resolveOrigin(req, body?.returnOrigin);
    let url: string | null = null;
    let linkType: 'account_onboarding' | 'express_dashboard' = 'account_onboarding';

    if (action === 'dashboard_link' && summary.payoutVerified) {
      try {
        const loginLink = await stripe.accounts.createLoginLink(accountId);
        url = loginLink.url;
        linkType = 'express_dashboard';
      } catch {
        // Fallback to account_onboarding if loginLink is unavailable
      }
    }

    if (!url) {
      const accountLink = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${origin}/?stripe_connect_refresh=1&account_id=${encodeURIComponent(accountId)}`,
        return_url: `${origin}/?stripe_connect_return=1&account_id=${encodeURIComponent(accountId)}`,
        type: 'account_onboarding',
      });
      url = accountLink.url;
      linkType = 'account_onboarding';
    }

    return NextResponse.json({
      success: true,
      url,
      linkType,
      accountId,
      payout_verified: summary.payoutVerified,
      payouts_enabled: summary.payoutsEnabled,
      charges_enabled: summary.chargesEnabled,
      details_submitted: summary.detailsSubmitted,
      transfers_active: summary.transfersActive,
      requirements_due: summary.requirementsDue,
      ibanMasked: ibanResult.masked,
      accountHolder: holderResult.normalizedHolder,
    });
  } catch (error: any) {
    console.error('[Stripe Connect POST] Errore:', error);
    return NextResponse.json(
      {
        error:
          error?.message ||
          'Impossibile avviare la verifica bancaria su Stripe Connect.',
        code: 'stripe_connect_error',
      },
      { status: 500 }
    );
  }
}
