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
  requireVerifiedCreatorStripeAccount,
  serializeMergedBroadcastNotes,
} from '@/lib/stripe/escrowState';
import { sendOrderLifecycleEmails } from '@/lib/email/notifications';
import {
  cleanText,
  validateClientBroadcastRequestPayload,
  validateCreatorPortfolioWorkPayload,
} from '@/lib/validation/orderValidation';

function formatEuroDisplay(amount: number): string {
  return '€ ' + amount.toFixed(2).replace('.', ',');
}

function normalizeColorHex(rawHex: unknown): string {
  if (typeof rawHex === 'number' && Number.isFinite(rawHex)) {
    return '#' + Math.max(0, Math.round(rawHex)).toString(16).padStart(6, '0');
  }
  const str = cleanText(rawHex);
  if (/^#[0-9a-f]{6}$/i.test(str)) {
    return str.toLowerCase();
  }
  return '#ff6600';
}

function extractMissingOptionalColumnName(err: any): string | null {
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
  if (pgrstMatch && pgrstMatch[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column\s+["']?([a-zA-Z0-9_]+)["']?\s+(?:of relation|does not exist)/i);
  if (pgMatch && pgMatch[1]) return pgMatch[1];
  return null;
}

const OPTIONAL_SCHEMA_COLUMNS = new Set([
  'showcase_work_id',
  'volume_cm3',
  'file_url',
  'maker_id',
  'request_id',
]);

function isTerminalRequestStatus(statusVal: unknown): boolean {
  const st = String(statusVal || '').toUpperCase().trim();
  if (!st) return false;
  if (
    st === 'PORTFOLIO_WORK' ||
    st === 'CERTIFIED_REVIEW' ||
    st === 'SYSTEM_USER_PROFILE' ||
    st === 'DELETED' ||
    st === 'CANCELLATA_DEFINITIVAMENTE'
  ) {
    return true;
  }
  return (
    st.includes('COMPLETAT') ||
    st.includes('CONSEGNAT') ||
    st.includes('SVINCOLAT') ||
    st.includes('ARCHIVIAT') ||
    st.includes('RIMBORSAT') ||
    st.includes('CANCELLAT') ||
    st.includes('RIFIUTAT') ||
    st.includes('REJECTED')
  );
}

async function findExistingActiveClientRequest(params: {
  db: any;
  clientId: string;
  showcaseWorkId?: string;
  title?: string;
  material?: string;
  dimensions?: string;
  quantity?: string;
  budget?: string;
}): Promise<any | null> {
  try {
    const { data } = await params.db
      .from('broadcast_requests')
      .select('*')
      .eq('client_id', params.clientId)
      .neq('status', 'SYSTEM_USER_PROFILE')
      .order('created_at', { ascending: false })
      .limit(50);

    if (!Array.isArray(data) || data.length === 0) return null;

    const targetWorkId = cleanText(params.showcaseWorkId).toLowerCase();
    const tenMinutesAgo = Date.now() - 10 * 60 * 1000;

    for (const row of data) {
      if (!row || !row.id) continue;
      if (isTerminalRequestStatus(row.status)) continue;
      const meta = parseBroadcastNotes(row.notes).meta || {};
      const rowShowcaseId = cleanText(
        row.showcase_work_id || meta.showcaseWorkId
      ).toLowerCase();

      if (targetWorkId) {
        if (rowShowcaseId && rowShowcaseId === targetWorkId) {
          return row;
        }
        continue;
      }

      // Custom request deduplication within a 10-minute window for identical active specs
      if (!rowShowcaseId) {
        const createdMs = row.created_at ? Date.parse(row.created_at) : 0;
        if (createdMs && createdMs < tenMinutesAgo) continue;
        const sameSpecs =
          cleanText(row.title).toLowerCase() === cleanText(params.title).toLowerCase() &&
          cleanText(row.material).toLowerCase() === cleanText(params.material).toLowerCase() &&
          cleanText(row.dimensions).toLowerCase() === cleanText(params.dimensions).toLowerCase() &&
          cleanText(row.quantity).toLowerCase() === cleanText(params.quantity).toLowerCase() &&
          cleanText(row.budget).toLowerCase() === cleanText(params.budget).toLowerCase();
        if (sameSpecs) {
          return row;
        }
      }
    }
  } catch (err) {
    console.warn('[API /api/requests] Duplicate check warning:', err);
  }
  return null;
}

async function resolveShowcaseArtworkTargetCreator(params: {
  db: any;
  showcaseWorkId?: string;
  explicitCreatorId?: unknown;
  explicitCreatorEmail?: unknown;
  explicitCreatorName?: unknown;
}): Promise<{
  makerUuid: string | null;
  creatorEmail: string | null;
  creatorName: string | null;
  workPhotoUrl: string | null;
}> {
  let makerUuid = isUuid(String(params.explicitCreatorId || ''))
    ? String(params.explicitCreatorId).trim()
    : null;
  let creatorEmail = cleanText(params.explicitCreatorEmail).toLowerCase() || null;
  let creatorName = cleanText(params.explicitCreatorName) || null;
  let workPhotoUrl: string | null = null;

  const workId = cleanText(params.showcaseWorkId);
  if (workId) {
    try {
      const { data: artRow } = await params.db
        .from('broadcast_requests')
        .select('id, client_id, maker_id, client_name, client_email, notes')
        .eq('id', workId)
        .maybeSingle();

      if (artRow) {
        const artMeta = parseBroadcastNotes(artRow.notes).meta || {};
        if (!makerUuid) {
          const candidate =
            artRow.maker_id || artRow.client_id || artMeta.creatorId || null;
          if (isUuid(String(candidate || ''))) {
            makerUuid = String(candidate).trim();
          }
        }
        if (!creatorEmail) {
          creatorEmail =
            cleanText(artMeta.creatorEmail || artRow.client_email).toLowerCase() || null;
        }
        if (!creatorName) {
          creatorName =
            cleanText(artMeta.creatorName || artRow.client_name) || null;
        }
        if (artMeta.photoUrl && !String(artMeta.photoUrl).startsWith('data:')) {
          workPhotoUrl = String(artMeta.photoUrl);
        }
      }
    } catch {}
  }

  if (!makerUuid && creatorEmail) {
    try {
      const { data: prof } = await params.db
        .from('profiles')
        .select('id, full_name, email')
        .ilike('email', creatorEmail)
        .maybeSingle();
      if (prof && isUuid(prof.id)) {
        makerUuid = prof.id;
        if (!creatorName && prof.full_name) creatorName = cleanText(prof.full_name);
      }
    } catch {}
    if (!makerUuid) {
      try {
        const { data: ur } = await params.db
          .from('user_roles')
          .select('user_id, full_name, email')
          .ilike('email', creatorEmail)
          .maybeSingle();
        if (ur && isUuid(ur.user_id)) {
          makerUuid = ur.user_id;
          if (!creatorName && ur.full_name) creatorName = cleanText(ur.full_name);
        }
      } catch {}
    }
  }

  return { makerUuid, creatorEmail, creatorName, workPhotoUrl };
}

async function insertBroadcastRequestWithFallback(params: {
  primaryDb: any;
  accessToken: string | null;
  strictRow: Record<string, any>;
  baseRow?: Record<string, any>;
}): Promise<{ data: any; error: any }> {
  const { primaryDb, accessToken, strictRow } = params;

  const attemptInsert = async (client: any) => {
    const candidate: Record<string, any> = { ...strictRow };
    for (let attempt = 0; attempt <= OPTIONAL_SCHEMA_COLUMNS.size; attempt++) {
      const res = await client
        .from('broadcast_requests')
        .insert([candidate])
        .select('*')
        .single();
      if (!res.error) {
        return res;
      }
      const missingCol = extractMissingOptionalColumnName(res.error);
      if (missingCol && OPTIONAL_SCHEMA_COLUMNS.has(missingCol) && missingCol in candidate) {
        console.warn(`[API /api/requests] Colonna opzionale "${missingCol}" assente sullo schema Supabase, retry mantenendo client_id e status:`, res.error.message);
        delete candidate[missingCol];
        continue;
      }
      return res;
    }
    return await client
      .from('broadcast_requests')
      .insert([candidate])
      .select('*')
      .single();
  };

  const res = await attemptInsert(primaryDb);
  if (res.error && accessToken) {
    const userScoped = createUserScopedSupabaseClient(accessToken);
    if (userScoped && userScoped !== primaryDb) {
      const scopedRes = await attemptInsert(userScoped);
      if (!scopedRes.error) {
        return scopedRes;
      }
    }
  }
  return res;
}

export async function POST(req: NextRequest) {
  const requestPath = req.nextUrl?.pathname || req.url || '/api/requests';
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;

    const {
      user: authUser,
      accessToken,
      error: authErr,
      status: authStatus,
      code: authCode,
      debug: authDebug,
    } = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage:
        "Devi effettuare l'accesso con un account autenticato prima di inviare o pubblicare.",
    });

    if (authErr || !authUser) {
      console.error('[API /api/requests] Auth verification rejected:', {
        requestPath,
        authStatus,
        authCode,
        authErr,
        authDebug,
      });
      return NextResponse.json(
        {
          success: false,
          code: authCode || 'auth_required',
          error: authErr || 'Sessione scaduta. Rieffettua il login.',
          debug: {
            requestPath,
            ...(authDebug || {}),
          },
        },
        { status: authStatus || 401 }
      );
    }

    const { hasUsableServiceKey } = getSupabasePublicConfig();
    const db =
      (hasUsableServiceKey
        ? supabaseAdmin
        : createUserScopedSupabaseClient(accessToken)) || supabaseAdmin;

    const kind = cleanText(
      body?.kind || (body?.status === 'PORTFOLIO_WORK' ? 'portfolio_work' : 'broadcast_request')
    ).toLowerCase();

    // =========================================================================
    // A. CREATOR PORTFOLIO / VETRINA 2D PUBLICATION
    // =========================================================================
    if (kind === 'portfolio_work') {
      const validation = validateCreatorPortfolioWorkPayload(body);
      if (!validation.valid || !validation.value) {
        return NextResponse.json(
          {
            success: false,
            code: 'validation_error',
            error: validation.firstErrorMessage || 'Compila prima tutti i campi obbligatori.',
            fieldErrors: validation.errors,
          },
          { status: 400 }
        );
      }

      const stripeVerify = await requireVerifiedCreatorStripeAccount({
        makerUserId: authUser.id,
        makerEmail: authUser.email,
        makerName:
          cleanText(body.creatorName) ||
          cleanText(authUser.user_metadata?.full_name) ||
          cleanText(authUser.user_metadata?.name) ||
          null,
        userAccessToken: accessToken,
      });
      if (!stripeVerify.verified) {
        return NextResponse.json(
          {
            success: false,
            code: 'STRIPE_CONNECT_REQUIRED',
            error:
              'Pubblicazione in Vetrina 2D bloccata: completa prima il collegamento e la verifica del tuo account su Stripe Connect.',
            payout_verified: stripeVerify.payoutVerified,
            payouts_enabled: stripeVerify.payoutsEnabled,
            details_submitted: stripeVerify.detailsSubmitted,
            stripeAccountId: stripeVerify.stripeAccountId,
            requirements_due: stripeVerify.requirementsDue,
          },
          { status: 403 }
        );
      }

      const v = validation.value;
      const stripeFee =
        Math.round((v.baseMakerPrice * 0.015 + 0.25) * 100) / 100;
      const finalPriceWithTax = parseFloat((v.baseMakerPrice + stripeFee).toFixed(2));
      const formattedPrice = formatEuroDisplay(finalPriceWithTax);
      const colorHex = normalizeColorHex(body.colorHex);
      const creatorName =
        cleanText(body.creatorName) ||
        cleanText(authUser.user_metadata?.full_name) ||
        cleanText(authUser.user_metadata?.name) ||
        authUser.email.split('@')[0] ||
        'Maker Certificato';
      const creatorEmail = authUser.email.toLowerCase().trim();

      const workObj = {
        id: v.id,
        title: v.title,
        description: v.description,
        category: v.category,
        material: v.material,
        color: v.color,
        colorHex,
        dimensions: v.dimensions,
        quantity: v.quantity,
        infill: v.infill,
        price: formattedPrice,
        baseMakerPrice: v.baseMakerPrice,
        stripeFee,
        photoUrl: v.photoUrl,
        creatorId: authUser.id,
        creatorName,
        creatorEmail,
        createdAt: cleanText(body.createdAt) || new Date().toISOString(),
      };

      const baseRow: Record<string, any> = {
        id: v.id,
        title: 'PORTFOLIO_WORK: ' + v.title,
        client_name: creatorName,
        client_email: creatorEmail,
        material: v.material,
        color: v.color,
        color_hex: colorHex,
        dimensions: v.dimensions,
        quantity: v.quantity,
        infill: v.infill,
        budget: formattedPrice,
        notes: JSON.stringify(workObj),
        status: 'PORTFOLIO_WORK',
      };

      const strictRow: Record<string, any> = {
        ...baseRow,
        request_id: v.id,
        client_id: authUser.id,
        maker_id: authUser.id,
      };

      const { data: insertedWorkRow, error: insErr } = await insertBroadcastRequestWithFallback({
        primaryDb: db,
        accessToken,
        strictRow,
        baseRow,
      });

      if (insErr) {
        console.error('[API /api/requests] Portfolio DB insert failed:', {
          requestPath,
          code: insErr.code,
          message: insErr.message,
          details: insErr.details,
          hint: insErr.hint,
        });
        return NextResponse.json(
          {
            success: false,
            code: 'db_insert_failed',
            error: 'Impossibile salvare la pubblicazione su Supabase: ' + insErr.message,
            debug: { requestPath, dbCode: insErr.code, details: insErr.details, hint: insErr.hint },
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        id: (insertedWorkRow && insertedWorkRow.id) || v.id,
        kind: 'portfolio_work',
        work: workObj,
        row: insertedWorkRow || strictRow,
      });
    }

    // =========================================================================
    // B. CLIENT BROADCAST / DIRECT SHOWCASE REQUEST
    // =========================================================================
    const validation = validateClientBroadcastRequestPayload(body);
    if (!validation.valid || !validation.value) {
      return NextResponse.json(
        {
          success: false,
          code: 'validation_error',
          error: validation.firstErrorMessage || 'Compila prima tutti i campi obbligatori.',
          fieldErrors: validation.errors,
        },
        { status: 400 }
      );
    }

    const v = validation.value;
    const ship = v.shipping;
    const clientEmail = authUser.email.toLowerCase().trim();
    const clientName =
      cleanText(body.clientName) ||
      ship.name ||
      cleanText(authUser.user_metadata?.full_name) ||
      'Cliente';
    const showcaseWorkId = cleanText(body.showcaseWorkId) || '';
    const isDirectShowcase = Boolean(
      body.isDirectShowcase || body.isShowcaseOrder || showcaseWorkId
    );
    const colorHex = normalizeColorHex(body.colorHex);
    const budgetStr = formatEuroDisplay(v.budgetEur);

    // 1. Strict Idempotency (find-or-create): never create duplicate active requests
    const existingActive = await findExistingActiveClientRequest({
      db,
      clientId: authUser.id,
      showcaseWorkId,
      title: v.title,
      material: v.material,
      dimensions: v.dimensions,
      quantity: v.quantity,
      budget: budgetStr,
    });

    if (existingActive) {
      console.log('[API /api/requests] Deduplicated existing active request:', {
        requestPath,
        existingId: existingActive.id,
        clientId: authUser.id,
        showcaseWorkId: showcaseWorkId || null,
      });
      return NextResponse.json({
        success: true,
        deduplicated: true,
        id: existingActive.id,
        kind: 'broadcast_request',
        request: existingActive,
      });
    }

    // 2. Authoritative Showcase Creator Resolution (never leave maker_id unlinked if resolvable)
    const creatorResolved = isDirectShowcase
      ? await resolveShowcaseArtworkTargetCreator({
          db,
          showcaseWorkId,
          explicitCreatorId: body.maker_id || body.targetCreatorId,
          explicitCreatorEmail: body.targetCreatorEmail,
          explicitCreatorName: body.targetCreatorName,
        })
      : { makerUuid: null, creatorEmail: null, creatorName: null, workPhotoUrl: null };

    const targetCreatorUuid = creatorResolved.makerUuid;
    const targetCreatorEmail =
      creatorResolved.creatorEmail ||
      cleanText(body.targetCreatorEmail).toLowerCase() ||
      null;
    const targetCreatorName =
      creatorResolved.creatorName || cleanText(body.targetCreatorName) || null;

    const safeWorkPhotoUrl =
      creatorResolved.workPhotoUrl ||
      (body.workPhotoUrl && !String(body.workPhotoUrl).startsWith('data:')
        ? String(body.workPhotoUrl)
        : null);
    const resolvedFileUrl =
      v.fileUrl ||
      safeWorkPhotoUrl ||
      (v.fileName ? `cad://${encodeURIComponent(v.fileName)}` : null);

    const notesStr = serializeMergedBroadcastNotes(body.notes || body.rawUserNotes || '', {
      requestId: v.id,
      userId: authUser.id,
      client_id: authUser.id,
      maker_id: targetCreatorUuid || undefined,
      clientEmail,
      usage: v.usage,
      volumeCm3: v.volumeCm3 > 0 ? v.volumeCm3 : undefined,
      fileUrl: resolvedFileUrl || undefined,
      deadline: cleanText(body.deadline) || 'Standard 3-5 giorni',
      shippingName: ship.name,
      shippingStreet: ship.street,
      shippingCity: ship.city,
      shippingCap: ship.cap,
      shippingProv: ship.prov,
      shippingPhone: ship.phone,
      shippingCountry: ship.country,
      shippingNotes: ship.notes,
      shippingFull: ship.full,
      legalAccepted: true,
      isDirectShowcase,
      isShowcaseOrder: isDirectShowcase,
      targetCreatorId: targetCreatorUuid || body.targetCreatorId || undefined,
      targetCreatorName: targetCreatorName || undefined,
      targetCreatorEmail: targetCreatorEmail || undefined,
      workPhotoUrl: safeWorkPhotoUrl || undefined,
      showcaseWorkId: showcaseWorkId || undefined,
    });

    const basePayload: Record<string, any> = {
      id: v.id,
      title: v.title,
      client_name: clientName,
      client_city: `${ship.city} (${ship.prov})`,
      client_email: clientEmail,
      material: v.material,
      color: v.color,
      color_hex: colorHex,
      tolerance: v.tolerance,
      infill: v.infill,
      quantity: v.quantity,
      dimensions: v.dimensions,
      volume_cm3: v.volumeCm3 > 0 ? v.volumeCm3 : null,
      budget: budgetStr,
      notes: notesStr,
      status: 'open',
      file_name: v.fileName,
      file_url: resolvedFileUrl,
      maker_name: null,
    };

    const strictPayload: Record<string, any> = {
      ...basePayload,
      request_id: v.id,
      client_id: authUser.id,
      maker_id: targetCreatorUuid,
      ...(showcaseWorkId ? { showcase_work_id: showcaseWorkId } : {}),
    };

    const { data: insertedRow, error: insErr } = await insertBroadcastRequestWithFallback({
      primaryDb: db,
      accessToken,
      strictRow: strictPayload,
      baseRow: basePayload,
    });

    if (insErr) {
      // Handle race condition hitting DB partial unique constraint (23505) deterministically
      if (String(insErr.code || '') === '23505' && showcaseWorkId) {
        const raceWinner = await findExistingActiveClientRequest({
          db,
          clientId: authUser.id,
          showcaseWorkId,
        });
        if (raceWinner) {
          return NextResponse.json({
            success: true,
            deduplicated: true,
            id: raceWinner.id,
            kind: 'broadcast_request',
            request: raceWinner,
          });
        }
      }
      console.error('[API /api/requests] Broadcast DB insert failed:', {
        requestPath,
        code: insErr.code,
        message: insErr.message,
        details: insErr.details,
        hint: insErr.hint,
      });
      return NextResponse.json(
        {
          success: false,
          code: 'db_insert_failed',
          error: `Impossibile salvare la richiesta su Supabase (${insErr.code || 'ERR'}): ${insErr.message}${insErr.details ? ' — ' + insErr.details : ''}`,
          debug: { requestPath, dbCode: insErr.code, details: insErr.details, hint: insErr.hint },
        },
        { status: 500 }
      );
    }

    const savedDbRow = insertedRow || strictPayload;

    // 3. Fire real server-side transactional emails via Nodemailer Gmail SMTP (Client + Creator / Pool)
    let emailDelivery: any = null;
    try {
      const outcomes = await sendOrderLifecycleEmails({
        eventType: isDirectShowcase ? 'showcase_request_created' : 'custom_request_created',
        orderId: savedDbRow.id || v.id,
        requestRow: savedDbRow,
        fallbackClientEmail: clientEmail,
        fallbackMakerEmail: targetCreatorEmail,
        fallbackClientName: clientName,
        fallbackMakerName: targetCreatorName,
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
      console.error('[API /api/requests] Non-blocking email trigger error:', mailErr);
    }

    return NextResponse.json({
      success: true,
      deduplicated: false,
      id: savedDbRow.id || v.id,
      kind: 'broadcast_request',
      request: savedDbRow,
      emailDelivery,
    });
  } catch (err: any) {
    console.error('[Requests API] Errore:', err);
    return NextResponse.json(
      {
        success: false,
        error: err?.message || 'Errore interno durante il salvataggio della richiesta.',
      },
      { status: 500 }
    );
  }
}
