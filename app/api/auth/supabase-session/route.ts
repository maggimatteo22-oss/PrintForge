import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  isValidEmail,
  isValidLiveStripeAccountId,
  parseBroadcastNotes,
  toProfileRowId,
} from '@/lib/stripe/escrowState';
import {
  validateAccountHolderMatchesCreator,
  validateIbanStrict,
} from '@/lib/stripe/ibanValidator';

function normalizeRole(role: unknown): 'client' | 'creator' {
  const r = String(role || '').toLowerCase().trim();
  return r === 'creator' || r === 'maker' ? 'creator' : 'client';
}

function sanitizeCreatorDataWithValidatedIban(
  rawCreatorData: unknown,
  existingCreatorData: unknown
): { creatorData: Record<string, any> | null; error?: string; code?: string } {
  if (!rawCreatorData || typeof rawCreatorData !== 'object') {
    return {
      creatorData:
        existingCreatorData && typeof existingCreatorData === 'object'
          ? (existingCreatorData as Record<string, any>)
          : null,
    };
  }
  const merged = {
    ...(existingCreatorData && typeof existingCreatorData === 'object'
      ? (existingCreatorData as Record<string, any>)
      : {}),
    ...(rawCreatorData as Record<string, any>),
  };

  if (typeof merged.iban === 'string' && merged.iban.trim()) {
    const ibanCheck = validateIbanStrict(merged.iban);
    if (!ibanCheck.valid) {
      return {
        creatorData: null,
        error: ibanCheck.errorMessage || 'Codice IBAN non valido.',
        code: ibanCheck.errorCode || 'invalid_iban',
      };
    }
    merged.iban = ibanCheck.normalized;
    merged.ibanMasked = ibanCheck.masked;
    merged.ibanCountry = ibanCheck.country;
  }

  return { creatorData: merged };
}

function sanitizeIncomingPayoutConfig(params: {
  rawPayoutConfig: unknown;
  existingMeta: Record<string, any>;
  registeredName: string;
  email: string;
  creatorData?: Record<string, any> | null;
}): { payoutConfig: Record<string, any> | null; error?: string; code?: string } {
  const existingPayout = params.existingMeta?.payoutConfig || null;
  if (!params.rawPayoutConfig || typeof params.rawPayoutConfig !== 'object') {
    return { payoutConfig: existingPayout };
  }

  const incoming = params.rawPayoutConfig as Record<string, any>;
  const ibanRaw = String(incoming.iban || '').trim();
  if (!ibanRaw) {
    return { payoutConfig: existingPayout };
  }

  const ibanCheck = validateIbanStrict(ibanRaw);
  if (!ibanCheck.valid) {
    return {
      payoutConfig: null,
      error: ibanCheck.errorMessage || 'Codice IBAN non valido.',
      code: ibanCheck.errorCode || 'invalid_iban',
    };
  }

  const holderCheck = validateAccountHolderMatchesCreator({
    accountHolder: incoming.accountHolder,
    registeredFullName: params.registeredName,
    registeredEmail: params.email,
    registeredBusinessName:
      params.creatorData?.businessName ||
      params.creatorData?.companyName ||
      params.existingMeta?.creatorData?.businessName,
    creatorData: params.creatorData || params.existingMeta?.creatorData || null,
  });

  if (!holderCheck.valid) {
    return {
      payoutConfig: null,
      error: holderCheck.errorMessage || 'Intestatario del conto non valido.',
      code: holderCheck.errorCode || 'holder_mismatch',
    };
  }

  // Server-authoritative verification flags ONLY (clients can never self-approve KYC/payouts)
  const serverStripeId = isValidLiveStripeAccountId(params.existingMeta?.stripeAccountId)
    ? String(params.existingMeta.stripeAccountId).trim()
    : isValidLiveStripeAccountId(existingPayout?.stripeAccountId)
    ? String(existingPayout.stripeAccountId).trim()
    : null;

  const sameIbanAsVerified =
    Boolean(existingPayout?.iban) && existingPayout.iban === ibanCheck.normalized;
  const keepVerified =
    Boolean(serverStripeId) &&
    sameIbanAsVerified &&
    Boolean(params.existingMeta?.payoutVerified) &&
    Boolean(params.existingMeta?.payoutsEnabled);

  return {
    payoutConfig: {
      ...(existingPayout || {}),
      accountHolder: holderCheck.normalizedHolder,
      iban: ibanCheck.normalized,
      ibanFormatted: ibanCheck.formatted,
      ibanMasked: ibanCheck.masked,
      country: ibanCheck.country,
      taxId: incoming.taxId ? String(incoming.taxId).toUpperCase().trim() : null,
      stripeAccountId: serverStripeId,
      payout_verified: keepVerified,
      payouts_enabled: keepVerified,
      charges_enabled: keepVerified ? Boolean(params.existingMeta?.chargesEnabled) : false,
      details_submitted: keepVerified ? Boolean(params.existingMeta?.detailsSubmitted) : false,
      verificationStatus: keepVerified ? 'verified' : 'pending_stripe_kyc',
      configuredAt: existingPayout?.configuredAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
}

async function upsertUserRoleBestEffort(params: {
  userId: string;
  role: 'client' | 'creator';
  email: string;
  fullName: string;
}) {
  try {
    await supabaseAdmin.from('user_roles').upsert(
      {
        user_id: params.userId,
        role: params.role,
        email: params.email,
        full_name: params.fullName,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
  } catch {
    // Table user_roles may not exist yet before running SQL migration
  }
}

async function upsertSafeCloudProfile(params: {
  userId: string;
  email: string;
  name: string;
  role: 'client' | 'creator';
  creatorData?: Record<string, any> | null;
  payoutConfig?: Record<string, any> | null;
}) {
  const cleanId = toProfileRowId(params.email);
  const { data: existing } = await supabaseAdmin
    .from('broadcast_requests')
    .select('notes')
    .eq('id', cleanId)
    .maybeSingle();

  const existingMeta = existing?.notes ? parseBroadcastNotes(existing.notes).meta : {};

  let profileStripeState: Record<string, any> = {};
  try {
    const { data: prof } = await supabaseAdmin
      .from('profiles')
      .select('stripe_account_id, payout_verified, stripe_payouts_enabled, stripe_charges_enabled, stripe_details_submitted')
      .eq('id', params.userId)
      .maybeSingle();
    if (prof) profileStripeState = prof;
  } catch {
    // profiles table may not exist or lack columns yet
  }

  const verifiedStripeAccountId =
    (isValidLiveStripeAccountId(profileStripeState?.stripe_account_id) &&
      String(profileStripeState.stripe_account_id).trim()) ||
    (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) &&
      String(existingMeta.stripeAccountId).trim()) ||
    (isValidLiveStripeAccountId(params.payoutConfig?.stripeAccountId) &&
      String(params.payoutConfig?.stripeAccountId).trim()) ||
    null;

  const payoutsEnabled = Boolean(
    verifiedStripeAccountId &&
      (profileStripeState?.stripe_payouts_enabled === true ||
        (profileStripeState?.stripe_payouts_enabled === undefined &&
          existingMeta?.payoutsEnabled === true))
  );
  const detailsSubmitted = Boolean(
    verifiedStripeAccountId &&
      (profileStripeState?.stripe_details_submitted === true ||
        (profileStripeState?.stripe_details_submitted === undefined &&
          existingMeta?.detailsSubmitted === true))
  );
  const chargesEnabled = Boolean(
    verifiedStripeAccountId &&
      (profileStripeState?.stripe_charges_enabled === true ||
        (profileStripeState?.stripe_charges_enabled === undefined &&
          existingMeta?.chargesEnabled === true))
  );
  const payoutVerified = Boolean(verifiedStripeAccountId && payoutsEnabled && detailsSubmitted);

  const sanitizedNotesObj: Record<string, any> = {
    ...existingMeta,
    id: params.userId,
    userId: params.userId,
    isLoggedIn: true,
    role: params.role,
    name: params.name || existingMeta.name || params.email.split('@')[0],
    email: params.email,
    avatar: (params.name ? params.name.charAt(0) : params.email.charAt(0)).toUpperCase(),
    stripeAccountId: verifiedStripeAccountId,
    stripeConnected: payoutVerified,
    payoutVerified,
    payoutsEnabled,
    chargesEnabled,
    detailsSubmitted,
    creatorData: params.creatorData ?? existingMeta.creatorData ?? null,
    payoutConfig: params.payoutConfig ?? existingMeta.payoutConfig ?? null,
    syncedAt: new Date().toISOString(),
  };
  delete sanitizedNotesObj.password;

  const basePayload: Record<string, any> = {
    id: cleanId,
    title: 'PF Profile: ' + sanitizedNotesObj.name,
    client_name: sanitizedNotesObj.name,
    client_email: params.email,
    status: 'SYSTEM_USER_PROFILE',
    maker_name: params.role === 'creator' ? sanitizedNotesObj.name : null,
    notes: JSON.stringify(sanitizedNotesObj),
  };

  const withIsolationCols = {
    ...basePayload,
    request_id: cleanId,
    client_id: params.userId,
  };

  const { error } = await supabaseAdmin
    .from('broadcast_requests')
    .upsert(withIsolationCols, { onConflict: 'id' });

  if (error) {
    // Fallback gracefully if SQL migration columns do not exist yet
    await supabaseAdmin
      .from('broadcast_requests')
      .upsert(basePayload, { onConflict: 'id' });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const mode = String(body?.mode || '').trim();

    if (mode === 'register') {
      const email = String(body?.email || '').toLowerCase().trim();
      const password = String(body?.password || '');
      const name = String(body?.name || '').trim() || email.split('@')[0];
      const role = normalizeRole(body?.role);

      if (!isValidEmail(email)) {
        return NextResponse.json({ error: 'Indirizzo email non valido.' }, { status: 400 });
      }
      if (password.length < 6) {
        return NextResponse.json(
          { error: 'La password deve contenere almeno 6 caratteri.' },
          { status: 400 }
        );
      }

      const regCreatorRes = sanitizeCreatorDataWithValidatedIban(body?.creatorData, null);
      if (regCreatorRes.error) {
        return NextResponse.json(
          { error: regCreatorRes.error, code: regCreatorRes.code || 'invalid_iban' },
          { status: 400 }
        );
      }

      const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: name,
          name,
          role,
        },
      });

      if (createErr || !created?.user) {
        const msg = String(createErr?.message || '').toLowerCase();
        if (msg.includes('already') || msg.includes('exists') || msg.includes('registered')) {
          return NextResponse.json(
            { error: 'Questa email è già registrata! Accedi con la tua password.' },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: createErr?.message || 'Errore creazione account Supabase Auth.' },
          { status: 400 }
        );
      }

      const userId = created.user.id;
      await upsertUserRoleBestEffort({ userId, role, email, fullName: name });
      await upsertSafeCloudProfile({
        userId,
        email,
        name,
        role,
        creatorData: regCreatorRes.creatorData,
      });

      return NextResponse.json({
        success: true,
        user: { id: userId, email, name, role },
      });
    }

    if (mode === 'login_prepare') {
      const email = String(body?.email || '').toLowerCase().trim();
      const password = String(body?.password || '');

      if (!isValidEmail(email) || !password) {
        return NextResponse.json({ error: 'Credenziali mancanti.' }, { status: 400 });
      }

      // Migra solo vecchi profili pre-Auth presenti su broadcast_requests verificando la password legacy
      const profileId = toProfileRowId(email);
      const { data: legacyRow } = await supabaseAdmin
        .from('broadcast_requests')
        .select('notes')
        .eq('id', profileId)
        .maybeSingle();

      if (!legacyRow?.notes) {
        return NextResponse.json({ error: 'Account non trovato.' }, { status: 401 });
      }

      const parsed = parseBroadcastNotes(legacyRow.notes).meta;
      if (!parsed.password || String(parsed.password) !== password) {
        return NextResponse.json({ error: 'Credenziali non valide.' }, { status: 401 });
      }

      const role = normalizeRole(parsed.role);
      const name = String(parsed.name || email.split('@')[0]);

      const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: name,
          name,
          role,
        },
      });

      if (createErr || !created?.user) {
        return NextResponse.json(
          { error: createErr?.message || 'Errore migrazione account.' },
          { status: 400 }
        );
      }

      const userId = created.user.id;
      await upsertUserRoleBestEffort({ userId, role, email, fullName: name });
      await upsertSafeCloudProfile({
        userId,
        email,
        name,
        role,
        creatorData: parsed.creatorData || null,
        payoutConfig: parsed.payoutConfig || null,
      });

      // Collega eventuali vecchie richieste dello stesso client_email al nuovo UUID (se colonna client_id già presente)
      try {
        await supabaseAdmin
          .from('broadcast_requests')
          .update({ client_id: userId })
          .ilike('client_email', email)
          .is('client_id', null);
      } catch {
        // Ignore if client_id column does not exist yet
      }

      return NextResponse.json({
        success: true,
        migrated: true,
        user: { id: userId, email, name, role },
      });
    }

    if (mode === 'sync_role' || mode === 'profile_lookup') {
      const authHeader = req.headers.get('authorization') || '';
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : String(body?.accessToken || '').trim();

      if (!bearerToken) {
        return NextResponse.json({ error: 'Token sessione mancante.' }, { status: 401 });
      }

      const { data: authData, error: authErr } = await supabaseAdmin.auth.getUser(bearerToken);
      const authUser = authData?.user;
      if (authErr || !authUser || !authUser.email) {
        return NextResponse.json({ error: 'Sessione non valida o scaduta.' }, { status: 401 });
      }

      const email = authUser.email.toLowerCase().trim();
      const profileId = toProfileRowId(email);
      const { data: existing } = await supabaseAdmin
        .from('broadcast_requests')
        .select('notes')
        .eq('id', profileId)
        .maybeSingle();

      const existingMeta = existing?.notes ? parseBroadcastNotes(existing.notes).meta : {};
      delete existingMeta.password;

      if (mode === 'profile_lookup') {
        const metaRole =
          authUser.user_metadata?.role === 'creator' ||
          existingMeta.role === 'creator'
            ? 'creator'
            : existingMeta.role === 'client'
            ? 'client'
            : null;
        let profRow: any = null;
        try {
          const { data } = await supabaseAdmin
            .from('profiles')
            .select('stripe_account_id, payout_verified, stripe_payouts_enabled, stripe_charges_enabled, stripe_details_submitted')
            .eq('id', authUser.id)
            .maybeSingle();
          profRow = data;
        } catch {
          // profiles table or columns optional in legacy setup
        }
        const stripeAccountId =
          (isValidLiveStripeAccountId(profRow?.stripe_account_id) &&
            String(profRow.stripe_account_id).trim()) ||
          (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) &&
            String(existingMeta.stripeAccountId).trim()) ||
          null;
        const payoutsEnabled = Boolean(
          stripeAccountId &&
            (profRow?.stripe_payouts_enabled === true ||
              (profRow?.stripe_payouts_enabled === undefined && existingMeta?.payoutsEnabled === true))
        );
        const detailsSubmitted = Boolean(
          stripeAccountId &&
            (profRow?.stripe_details_submitted === true ||
              (profRow?.stripe_details_submitted === undefined && existingMeta?.detailsSubmitted === true))
        );
        const chargesEnabled = Boolean(
          stripeAccountId &&
            (profRow?.stripe_charges_enabled === true ||
              (profRow?.stripe_charges_enabled === undefined && existingMeta?.chargesEnabled === true))
        );
        const payoutVerified = Boolean(stripeAccountId && payoutsEnabled && detailsSubmitted);

        return NextResponse.json({
          success: true,
          profile: existing
            ? {
                ...existingMeta,
                id: authUser.id,
                userId: authUser.id,
                email,
                role: metaRole,
                stripeAccountId,
                payoutVerified,
                payoutsEnabled,
                chargesEnabled,
                detailsSubmitted,
                stripeConnected: payoutVerified,
                payoutConfig: existingMeta?.payoutConfig
                  ? {
                      ...existingMeta.payoutConfig,
                      stripeAccountId,
                      payout_verified: payoutVerified,
                      payouts_enabled: payoutsEnabled,
                      charges_enabled: chargesEnabled,
                      details_submitted: detailsSubmitted,
                    }
                  : null,
              }
            : null,
        });
      }

      const role = normalizeRole(body?.role || authUser.user_metadata?.role || existingMeta.role);
      const name =
        String(
          body?.name ||
            body?.fullName ||
            authUser.user_metadata?.full_name ||
            authUser.user_metadata?.name ||
            existingMeta.name ||
            email.split('@')[0]
        ).trim();

      const sanitizedCreatorRes = sanitizeCreatorDataWithValidatedIban(
        body?.creatorData,
        existingMeta.creatorData
      );
      if (sanitizedCreatorRes.error) {
        return NextResponse.json(
          { error: sanitizedCreatorRes.error, code: sanitizedCreatorRes.code || 'invalid_iban' },
          { status: 400 }
        );
      }

      // Identity source of truth for validating bank account holder: existing auth/profile identity
      const authoritativeRegisteredName =
        String(
          authUser.user_metadata?.full_name ||
            authUser.user_metadata?.name ||
            existingMeta.name ||
            name
        ).trim();

      const sanitizedPayoutRes = sanitizeIncomingPayoutConfig({
        rawPayoutConfig: body?.payoutConfig,
        existingMeta,
        registeredName: authoritativeRegisteredName,
        email,
        creatorData: sanitizedCreatorRes.creatorData,
      });
      if (sanitizedPayoutRes.error) {
        return NextResponse.json(
          { error: sanitizedPayoutRes.error, code: sanitizedPayoutRes.code || 'invalid_payout' },
          { status: 400 }
        );
      }

      await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
        user_metadata: {
          ...(authUser.user_metadata || {}),
          role,
          full_name: name,
          name,
        },
      });

      await upsertUserRoleBestEffort({
        userId: authUser.id,
        role,
        email,
        fullName: name,
      });

      await upsertSafeCloudProfile({
        userId: authUser.id,
        email,
        name,
        role,
        creatorData: sanitizedCreatorRes.creatorData,
        payoutConfig: sanitizedPayoutRes.payoutConfig,
      });

      return NextResponse.json({
        success: true,
        user: {
          id: authUser.id,
          email,
          name,
          role,
          payoutVerified: Boolean(sanitizedPayoutRes.payoutConfig?.payout_verified),
          payoutsEnabled: Boolean(sanitizedPayoutRes.payoutConfig?.payouts_enabled),
          stripeAccountId: sanitizedPayoutRes.payoutConfig?.stripeAccountId || existingMeta?.stripeAccountId || null,
        },
      });
    }

    return NextResponse.json({ error: 'Modalità auth non valida.' }, { status: 400 });
  } catch (err: any) {
    console.error('[Auth Bridge API] Errore:', err);
    return NextResponse.json(
      { error: err?.message || 'Errore autenticazione Supabase.' },
      { status: 500 }
    );
  }
}
