import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { authenticateSupabaseRequest, createUserScopedSupabaseClient } from '@/lib/supabase/serverAuth';
import {
  isValidEmail,
  isValidLiveStripeAccountId,
  parseBroadcastNotes,
  toProfileRowId,
} from '@/lib/stripe/escrowState';
import {
  validateAccountHolderCoherent,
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
}): { payoutConfig: Record<string, any> | null; error?: string; code?: string } {
  const existingPayout = params.existingMeta?.payoutConfig || null;
  if (!params.rawPayoutConfig || typeof params.rawPayoutConfig !== 'object') {
    return { payoutConfig: existingPayout };
  }

  const incoming = params.rawPayoutConfig as Record<string, any>;
  const holderRaw = String(incoming.accountHolder || '').trim();
  const ibanRaw = String(incoming.iban || '').trim();
  if (!holderRaw && !ibanRaw) {
    return { payoutConfig: existingPayout };
  }

  const holderCheck = validateAccountHolderCoherent({
    accountHolder: holderRaw,
  });

  if (!holderCheck.valid) {
    return {
      payoutConfig: null,
      error: holderCheck.errorMessage || 'Intestatario del conto non valido.',
      code: holderCheck.errorCode || 'invalid_account_holder',
    };
  }

  const ibanCheck = validateIbanStrict(ibanRaw);
  if (!ibanCheck.valid) {
    return {
      payoutConfig: null,
      error: ibanCheck.errorMessage || 'Codice IBAN non valido.',
      code: ibanCheck.errorCode || 'invalid_iban',
    };
  }

  const serverStripeId = isValidLiveStripeAccountId(params.existingMeta?.stripeAccountId)
    ? String(params.existingMeta.stripeAccountId).trim()
    : isValidLiveStripeAccountId(existingPayout?.stripeAccountId)
    ? String(existingPayout.stripeAccountId).trim()
    : null;

  const {
    payout_verified: _omitPv,
    payouts_enabled: _omitPe,
    charges_enabled: _omitCe,
    details_submitted: _omitDs,
    transfers_active: _omitTa,
    verificationStatus: _omitVs,
    ...cleanExistingPayout
  } = (existingPayout || {}) as Record<string, any>;

  return {
    payoutConfig: {
      ...cleanExistingPayout,
      accountHolder: holderCheck.normalizedHolder,
      iban: ibanCheck.normalized,
      ibanFormatted: ibanCheck.formatted,
      ibanMasked: ibanCheck.masked,
      country: ibanCheck.country,
      taxId: incoming.taxId ? String(incoming.taxId).toUpperCase().trim() : null,
      ...(serverStripeId ? { stripeAccountId: serverStripeId } : {}),
      configuredAt: cleanExistingPayout?.configuredAt || new Date().toISOString(),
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
    const { error } = await supabaseAdmin.from('user_roles').upsert(
      {
        user_id: params.userId,
        role: params.role,
        email: params.email,
        full_name: params.fullName,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
    if (error && !String(error.message || '').includes('PGRST205') && !String(error.code || '').includes('42P01')) {
      // Optional table: ignore missing-table errors safely
    }
  } catch {
    // Table user_roles may not exist yet before running SQL migration
  }
}

function sanitizeCreatorAddress(
  rawAddress: unknown,
  existingAddress: any
): Record<string, any> | null {
  const existing =
    existingAddress && typeof existingAddress === 'object' ? existingAddress : null;
  if (!rawAddress || typeof rawAddress !== 'object') {
    return existing;
  }
  const src = rawAddress as Record<string, any>;
  const makerName = String(src.makerName || '').trim();
  const street = String(src.street || '').trim();
  const city = String(src.city || '').trim();
  const cap = String(src.cap || '').trim();
  const prov = String(src.prov || '').toUpperCase().trim();
  const phone = String(src.phone || '').trim();

  if (!street || !city || !cap) {
    return existing;
  }

  return {
    makerName: makerName || existing?.makerName || 'Officina Maker 3D',
    street,
    city,
    cap,
    prov,
    phone,
    updatedAt: src.updatedAt ? String(src.updatedAt) : new Date().toISOString(),
  };
}

function sanitizeProfileBio(rawBio: unknown, existingBio?: unknown): string {
  if (rawBio === undefined) {
    return typeof existingBio === 'string' ? existingBio.trim().slice(0, 180) : '';
  }
  return String(rawBio || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function sanitizeProfileAvatarPhoto(rawPhoto: unknown, existingPhoto?: unknown): string | null {
  if (rawPhoto === undefined) {
    return typeof existingPhoto === 'string' && existingPhoto.trim() ? existingPhoto.trim() : null;
  }
  if (rawPhoto === null) return null;
  const val = String(rawPhoto).trim();
  if (!val) return null;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(val) && val.length <= 350000) {
    return val;
  }
  if (/^https?:\/\/\S+$/i.test(val) && val.length <= 2048) {
    return val;
  }
  return typeof existingPhoto === 'string' && existingPhoto.trim() ? existingPhoto.trim() : null;
}

async function upsertSafeCloudProfile(params: {
  userId: string;
  email: string;
  name: string;
  role: 'client' | 'creator';
  bio?: string;
  avatarPhoto?: string | null;
  creatorData?: Record<string, any> | null;
  payoutConfig?: Record<string, any> | null;
  creatorAddress?: Record<string, any> | null;
  userAccessToken?: string | null;
}) {
  const cleanId = toProfileRowId(params.email);
  const hasServiceKey = Boolean(
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
      !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder-service-key')
  );
  const dbClient = hasServiceKey
    ? supabaseAdmin
    : createUserScopedSupabaseClient(params.userAccessToken) || supabaseAdmin;

  const { data: existing } = await dbClient
    .from('broadcast_requests')
    .select('notes')
    .eq('id', cleanId)
    .maybeSingle();

  const existingMeta = existing?.notes ? parseBroadcastNotes(existing.notes).meta : {};

  const verifiedStripeAccountId =
    (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) &&
      String(existingMeta.stripeAccountId).trim()) ||
    (isValidLiveStripeAccountId(params.payoutConfig?.stripeAccountId) &&
      String(params.payoutConfig?.stripeAccountId).trim()) ||
    null;

  const payoutsEnabled = Boolean(
    verifiedStripeAccountId && existingMeta?.payoutsEnabled === true
  );
  const detailsSubmitted = Boolean(
    verifiedStripeAccountId && existingMeta?.detailsSubmitted === true
  );
  const chargesEnabled = Boolean(
    verifiedStripeAccountId && existingMeta?.chargesEnabled === true
  );
  const transfersActive = Boolean(
    verifiedStripeAccountId &&
      payoutsEnabled &&
      detailsSubmitted &&
      (existingMeta?.transfersActive === true ||
        existingMeta?.payoutConfig?.transfers_active === true ||
        chargesEnabled)
  );
  const payoutVerified = Boolean(
    verifiedStripeAccountId && payoutsEnabled && detailsSubmitted && transfersActive
  );
  const resolvedCreatorAddress =
    params.creatorAddress ?? existingMeta.creatorAddress ?? null;
  const resolvedBio = sanitizeProfileBio(params.bio, existingMeta.bio);
  const resolvedAvatarPhoto = sanitizeProfileAvatarPhoto(
    params.avatarPhoto,
    existingMeta.avatarPhoto
  );

  const sanitizedNotesObj: Record<string, any> = {
    ...existingMeta,
    id: params.userId,
    userId: params.userId,
    isLoggedIn: true,
    role: params.role,
    name: params.name || existingMeta.name || params.email.split('@')[0],
    email: params.email,
    avatar: (params.name ? params.name.charAt(0) : params.email.charAt(0)).toUpperCase(),
    bio: resolvedBio,
    avatarPhoto: resolvedAvatarPhoto,
    stripeAccountId: verifiedStripeAccountId,
    stripeConnected: payoutVerified,
    payoutVerified,
    payoutsEnabled,
    chargesEnabled,
    detailsSubmitted,
    transfersActive,
    creatorData: params.creatorData ?? existingMeta.creatorData ?? null,
    payoutConfig: params.payoutConfig
      ? {
          ...params.payoutConfig,
          stripeAccountId: verifiedStripeAccountId,
          payout_verified: payoutVerified,
          payouts_enabled: payoutsEnabled,
          charges_enabled: chargesEnabled,
          details_submitted: detailsSubmitted,
          transfers_active: transfersActive,
        }
      : existingMeta.payoutConfig ?? null,
    ...(resolvedCreatorAddress ? { creatorAddress: resolvedCreatorAddress } : {}),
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

  const { error } = await dbClient
    .from('broadcast_requests')
    .upsert(withIsolationCols, { onConflict: 'id' });

  if (error) {
    // Fallback gracefully if optional isolation columns are missing or mismatching
    const { error: fallbackErr } = await dbClient
      .from('broadcast_requests')
      .upsert(basePayload, { onConflict: 'id' });
    if (fallbackErr) {
      throw new Error(fallbackErr.message || 'Errore salvataggio profilo su broadcast_requests.');
    }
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
      const headerFallbackToken = req.headers.get('x-supabase-auth') || undefined;
      const authRes = await authenticateSupabaseRequest(req, {
        fallbackToken: body?.accessToken || headerFallbackToken,
        missingTokenMessage: 'Token sessione mancante.',
      });
      const authUser = authRes.user;
      if (!authUser || authRes.error) {
        return NextResponse.json(
          { error: authRes.error, code: authRes.code },
          { status: authRes.status }
        );
      }

      const email = authUser.email.toLowerCase().trim();
      const profileId = toProfileRowId(email);
      const hasServiceKey = Boolean(
        process.env.SUPABASE_SERVICE_ROLE_KEY &&
          !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder-service-key')
      );
      const dbClient = hasServiceKey
        ? supabaseAdmin
        : createUserScopedSupabaseClient(authRes.accessToken) || supabaseAdmin;
      const { data: existing } = await dbClient
        .from('broadcast_requests')
        .select('notes')
        .eq('id', profileId)
        .maybeSingle();

      const existingMeta = existing?.notes ? parseBroadcastNotes(existing.notes).meta : {};
      delete existingMeta.password;
      const fallbackMetaAddress = sanitizeCreatorAddress(
        authUser.user_metadata?.creatorAddress,
        null
      );
      const storedCreatorAddress = sanitizeCreatorAddress(
        existingMeta?.creatorAddress,
        fallbackMetaAddress
      );

      if (mode === 'profile_lookup') {
        const metaRole =
          authUser.user_metadata?.role === 'creator' ||
          existingMeta.role === 'creator'
            ? 'creator'
            : existingMeta.role === 'client'
            ? 'client'
            : null;
        const stripeAccountId =
          (isValidLiveStripeAccountId(existingMeta?.stripeAccountId) &&
            String(existingMeta.stripeAccountId).trim()) ||
          null;
        const payoutsEnabled = Boolean(
          stripeAccountId && existingMeta?.payoutsEnabled === true
        );
        const detailsSubmitted = Boolean(
          stripeAccountId && existingMeta?.detailsSubmitted === true
        );
        const chargesEnabled = Boolean(
          stripeAccountId && existingMeta?.chargesEnabled === true
        );
        const transfersActive = Boolean(
          stripeAccountId &&
            payoutsEnabled &&
            detailsSubmitted &&
            (existingMeta?.transfersActive === true ||
              existingMeta?.payoutConfig?.transfers_active === true ||
              chargesEnabled)
        );
        const payoutVerified = Boolean(
          stripeAccountId && payoutsEnabled && detailsSubmitted && transfersActive
        );

        return NextResponse.json({
          success: true,
          profile: existing || storedCreatorAddress
            ? {
                ...existingMeta,
                id: authUser.id,
                userId: authUser.id,
                email,
                role: metaRole,
                bio: sanitizeProfileBio(existingMeta?.bio, authUser.user_metadata?.bio),
                avatarPhoto: sanitizeProfileAvatarPhoto(
                  existingMeta?.avatarPhoto,
                  authUser.user_metadata?.avatar_photo || authUser.user_metadata?.avatarPhoto || null
                ),
                stripeAccountId,
                payoutVerified,
                payoutsEnabled,
                chargesEnabled,
                detailsSubmitted,
                transfersActive,
                stripeConnected: payoutVerified,
                ...(storedCreatorAddress ? { creatorAddress: storedCreatorAddress } : {}),
                payoutConfig: existingMeta?.payoutConfig
                  ? {
                      ...existingMeta.payoutConfig,
                      stripeAccountId,
                      payout_verified: payoutVerified,
                      payouts_enabled: payoutsEnabled,
                      charges_enabled: chargesEnabled,
                      details_submitted: detailsSubmitted,
                      transfers_active: transfersActive,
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

      const sanitizedPayoutRes = sanitizeIncomingPayoutConfig({
        rawPayoutConfig: body?.payoutConfig,
        existingMeta,
      });
      if (sanitizedPayoutRes.error) {
        return NextResponse.json(
          { error: sanitizedPayoutRes.error, code: sanitizedPayoutRes.code || 'invalid_payout' },
          { status: 400 }
        );
      }

      const finalCreatorAddress = sanitizeCreatorAddress(
        body?.creatorAddress,
        storedCreatorAddress
      );
      const finalBio = sanitizeProfileBio(
        body?.bio,
        existingMeta?.bio ?? authUser.user_metadata?.bio
      );
      const finalAvatarPhoto = sanitizeProfileAvatarPhoto(
        body?.avatarPhoto !== undefined ? body.avatarPhoto : body?.avatar_photo,
        existingMeta?.avatarPhoto ?? authUser.user_metadata?.avatar_photo ?? authUser.user_metadata?.avatarPhoto ?? null
      );

      const finalCreatorData =
        sanitizedPayoutRes.payoutConfig?.iban
          ? {
              ...(sanitizedCreatorRes.creatorData || {}),
              iban: sanitizedPayoutRes.payoutConfig.iban,
              ibanMasked: sanitizedPayoutRes.payoutConfig.ibanMasked,
              ibanCountry: sanitizedPayoutRes.payoutConfig.country,
            }
          : sanitizedCreatorRes.creatorData;

      try {
        await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
          user_metadata: {
            ...(authUser.user_metadata || {}),
            role,
            full_name: name,
            name,
            bio: finalBio,
            avatar_photo: finalAvatarPhoto,
            ...(finalCreatorAddress ? { creatorAddress: finalCreatorAddress } : {}),
          },
        });
      } catch {
        // Non-blocking if admin key is unavailable on edge/host; client also calls updateUser
      }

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
        bio: finalBio,
        avatarPhoto: finalAvatarPhoto,
        creatorData: finalCreatorData,
        payoutConfig: sanitizedPayoutRes.payoutConfig,
        creatorAddress: finalCreatorAddress,
        userAccessToken: authRes.accessToken,
      });

      return NextResponse.json({
        success: true,
        user: {
          id: authUser.id,
          email,
          name,
          role,
          bio: finalBio,
          avatarPhoto: finalAvatarPhoto,
          payoutConfig: sanitizedPayoutRes.payoutConfig,
          creatorAddress: finalCreatorAddress,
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
