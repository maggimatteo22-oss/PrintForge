import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isValidEmail, parseBroadcastNotes, toProfileRowId } from '@/lib/stripe/escrowState';

function normalizeRole(role: unknown): 'client' | 'creator' {
  const r = String(role || '').toLowerCase().trim();
  return r === 'creator' || r === 'maker' ? 'creator' : 'client';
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
  const sanitizedNotesObj: Record<string, any> = {
    ...existingMeta,
    id: params.userId,
    userId: params.userId,
    isLoggedIn: true,
    role: params.role,
    name: params.name || existingMeta.name || params.email.split('@')[0],
    email: params.email,
    avatar: (params.name ? params.name.charAt(0) : params.email.charAt(0)).toUpperCase(),
    stripeConnected: true,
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
        creatorData: body?.creatorData || null,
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
        return NextResponse.json({
          success: true,
          profile: existing
            ? {
                ...existingMeta,
                id: authUser.id,
                userId: authUser.id,
                email,
                role: metaRole,
              }
            : null,
        });
      }

      const role = normalizeRole(body?.role || authUser.user_metadata?.role || existingMeta.role);
      const name =
        String(
          body?.name ||
            authUser.user_metadata?.full_name ||
            authUser.user_metadata?.name ||
            existingMeta.name ||
            email.split('@')[0]
        ).trim();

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
        creatorData: body?.creatorData ?? existingMeta.creatorData ?? null,
        payoutConfig: body?.payoutConfig ?? existingMeta.payoutConfig ?? null,
      });

      return NextResponse.json({
        success: true,
        user: {
          id: authUser.id,
          email,
          name,
          role,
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
