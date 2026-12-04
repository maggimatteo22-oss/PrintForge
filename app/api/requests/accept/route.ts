import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  authenticateSupabaseRequest,
  createUserScopedSupabaseClient,
  getSupabasePublicConfig,
} from '@/lib/supabase/serverAuth';
import {
  isUuid,
  parseBroadcastNotes,
  serializeMergedBroadcastNotes,
} from '@/lib/stripe/escrowState';
import { sendOrderLifecycleEmails } from '@/lib/email/notifications';
import { cleanText } from '@/lib/validation/orderValidation';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const {
      user: authUser,
      accessToken,
      error: authErr,
      status: authStatus,
      code: authCode,
    } = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage: 'Accedi come Creator per prendere in carico questa richiesta.',
    });

    if (authErr || !authUser) {
      return NextResponse.json(
        { success: false, error: authErr || 'Autenticazione richiesta.', code: authCode || 'auth_required' },
        { status: authStatus || 401 }
      );
    }

    const requestId = cleanText(body?.requestId || body?.id);
    if (!requestId) {
      return NextResponse.json(
        { success: false, error: 'ID richiesta mancante.', code: 'missing_request_id' },
        { status: 400 }
      );
    }

    const { hasUsableServiceKey } = getSupabasePublicConfig();
    const db =
      (hasUsableServiceKey
        ? supabaseAdmin
        : createUserScopedSupabaseClient(accessToken)) || supabaseAdmin;

    const makerEmail = authUser.email.toLowerCase().trim();
    const makerUid = authUser.id;
    let makerName = cleanText(
      body?.makerName ||
        authUser.user_metadata?.full_name ||
        authUser.user_metadata?.name ||
        'Maker Certificato PrintForge'
    );

    // Check caller role from user_metadata, profiles, or user_roles
    let roleRaw = cleanText(authUser.user_metadata?.role).toLowerCase();
    try {
      const { data: prof } = await db
        .from('profiles')
        .select('role, full_name')
        .eq('id', makerUid)
        .maybeSingle();
      if (prof?.role) roleRaw = cleanText(prof.role).toLowerCase();
      if (!makerName && prof?.full_name) makerName = cleanText(prof.full_name);
    } catch {}
    if (!roleRaw) {
      try {
        const { data: ur } = await db
          .from('user_roles')
          .select('role')
          .eq('user_id', makerUid)
          .maybeSingle();
        if (ur?.role) roleRaw = cleanText(ur.role).toLowerCase();
      } catch {}
    }

    if (roleRaw && roleRaw !== 'creator' && roleRaw !== 'maker') {
      return NextResponse.json(
        {
          success: false,
          error: 'Solo un account Creator/Maker può prendere in carico una richiesta.',
          code: 'creator_role_required',
        },
        { status: 403 }
      );
    }

    const { data: existingRow, error: fetchErr } = await db
      .from('broadcast_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (fetchErr || !existingRow) {
      return NextResponse.json(
        {
          success: false,
          error: 'Richiesta non trovata su Supabase.',
          code: 'request_not_found',
        },
        { status: 404 }
      );
    }

    const rowClientId = cleanText(existingRow.client_id).toLowerCase();
    const rowClientEmail = cleanText(existingRow.client_email).toLowerCase();
    if (
      (rowClientId && rowClientId === makerUid.toLowerCase()) ||
      (rowClientEmail && rowClientEmail === makerEmail)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Non puoi prendere in carico una richiesta creata dal tuo stesso account.',
          code: 'cannot_accept_own',
        },
        { status: 403 }
      );
    }

    const meta = parseBroadcastNotes(existingRow.notes).meta || {};
    const statusLower = cleanText(existingRow.status).toLowerCase();
    const isAlreadyAcceptedBySomeone =
      statusLower === 'accepted' ||
      statusLower.includes('lavorazion') ||
      statusLower.includes('presa in carico') ||
      statusLower.includes('pagata in escrow') ||
      meta.isAccepted === true;

    const currentMakerId = cleanText(existingRow.maker_id || meta.makerUserId).toLowerCase();
    if (
      isAlreadyAcceptedBySomeone &&
      currentMakerId &&
      currentMakerId !== makerUid.toLowerCase()
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Questa richiesta è già stata presa in carico da un altro Maker.',
          code: 'already_accepted',
        },
        { status: 409 }
      );
    }

    // Check targeted showcase ownership if applicable
    const targetCreatorId = cleanText(meta.targetCreatorId).toLowerCase();
    const targetCreatorEmail = cleanText(meta.targetCreatorEmail).toLowerCase();
    const isDirectTargetMismatch = Boolean(
      (targetCreatorId && targetCreatorId !== makerUid.toLowerCase()) ||
        (!targetCreatorId && targetCreatorEmail && targetCreatorEmail !== makerEmail)
    );
    if (isDirectTargetMismatch) {
      return NextResponse.json(
        {
          success: false,
          error: 'Questa richiesta da Vetrina 2D è assegnata direttamente a un altro Creator.',
          code: 'target_creator_mismatch',
        },
        { status: 403 }
      );
    }

    const acceptedAt = new Date().toISOString();
    const isAlreadyPaid = Boolean(
      existingRow.escrow_paid === true ||
        existingRow.payment_status === 'paid_in_escrow' ||
        meta.escrowPaid === true
    );

    const mergedNotes = serializeMergedBroadcastNotes(existingRow.notes, {
      requestId,
      isAccepted: true,
      acceptedAt,
      status: 'accepted',
      escrowPaid: isAlreadyPaid,
      paymentStatus: isAlreadyPaid ? 'paid_in_escrow' : 'awaiting_checkout',
      assigned_creator_id: makerUid,
      maker_id: makerUid,
      makerName,
      makerEmail,
      makerUserId: makerUid,
    });

    const updatePayload: Record<string, any> = {
      status: 'accepted',
      maker_name: makerName,
      maker_id: isUuid(makerUid) ? makerUid : null,
      notes: mergedNotes,
    };

    const { data: updatedRows, error: updErr } = await db
      .from('broadcast_requests')
      .update(updatePayload)
      .eq('id', requestId)
      .select('*');

    let finalRow = Array.isArray(updatedRows) ? updatedRows[0] : null;
    if (updErr) {
      // Fallback without strict columns if migration pending
      const { maker_id: _omit, ...fallbackPayload } = updatePayload;
      const fallbackRes = await db
        .from('broadcast_requests')
        .update(fallbackPayload)
        .eq('id', requestId)
        .select('*');
      if (fallbackRes.error) {
        return NextResponse.json(
          {
            success: false,
            error: `Errore salvataggio presa in carico: ${fallbackRes.error.message}`,
            code: 'db_update_error',
          },
          { status: 500 }
        );
      }
      finalRow = Array.isArray(fallbackRes.data) ? fallbackRes.data[0] : null;
    }

    const acceptedRow = finalRow || { ...existingRow, ...updatePayload };
    let emailDelivery: any = null;
    try {
      const outcomes = await sendOrderLifecycleEmails({
        eventType: 'maker_accepted',
        orderId: requestId,
        requestRow: acceptedRow,
        fallbackMakerEmail: makerEmail,
        fallbackMakerName: makerName,
        appOrigin: req.headers.get('origin') || undefined,
        db,
      });
      emailDelivery = {
        clientDelivered: Boolean(outcomes.clientOutcome?.realDelivered),
        makerDelivered: Boolean(outcomes.makerOutcome?.realDelivered),
        clientError: outcomes.clientOutcome?.error || null,
        makerError: outcomes.makerOutcome?.error || null,
      };
    } catch (mailErr: any) {
      console.error('[API /api/requests/accept] Non-blocking email error:', mailErr);
    }

    return NextResponse.json({
      success: true,
      requestId,
      acceptedAt,
      makerName,
      makerEmail,
      makerUserId: makerUid,
      request: acceptedRow,
      emailDelivery,
    });
  } catch (err: any) {
    console.error('[API /api/requests/accept] Errore:', err);
    return NextResponse.json(
      {
        success: false,
        error: err?.message || 'Errore interno durante la presa in carico.',
        code: 'accept_internal_error',
      },
      { status: 500 }
    );
  }
}
