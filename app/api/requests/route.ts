import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  authenticateSupabaseRequest,
  createUserScopedSupabaseClient,
  getSupabasePublicConfig,
} from '@/lib/supabase/serverAuth';
import { isUuid, serializeMergedBroadcastNotes } from '@/lib/stripe/escrowState';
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

function isMissingColumnError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('request_id') ||
    msg.includes('client_id') ||
    msg.includes('maker_id')
  );
}

async function insertBroadcastRequestWithFallback(params: {
  primaryDb: any;
  accessToken: string | null;
  strictRow: Record<string, any>;
  baseRow: Record<string, any>;
}) {
  const { primaryDb, accessToken, strictRow, baseRow } = params;
  const attemptInsert = async (client: any) => {
    let res = await client.from('broadcast_requests').insert([strictRow]);
    if (res.error && isMissingColumnError(res.error)) {
      res = await client.from('broadcast_requests').insert([baseRow]);
    }
    return res;
  };

  let res = await attemptInsert(primaryDb);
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

      const { error: insErr } = await insertBroadcastRequestWithFallback({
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
        });
        return NextResponse.json(
          {
            success: false,
            code: 'db_insert_failed',
            error: 'Impossibile salvare la pubblicazione su Supabase: ' + insErr.message,
            debug: { requestPath, dbCode: insErr.code },
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        id: v.id,
        kind: 'portfolio_work',
        work: workObj,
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
    const targetCreatorUuid = isUuid(body.maker_id)
      ? String(body.maker_id).trim()
      : isUuid(body.targetCreatorId)
      ? String(body.targetCreatorId).trim()
      : null;

    const safeWorkPhotoUrl =
      body.workPhotoUrl && !String(body.workPhotoUrl).startsWith('data:')
        ? String(body.workPhotoUrl)
        : null;

    const notesStr = serializeMergedBroadcastNotes(body.notes || body.rawUserNotes || '', {
      requestId: v.id,
      userId: authUser.id,
      client_id: authUser.id,
      maker_id: targetCreatorUuid || undefined,
      clientEmail,
      usage: v.usage,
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
      isDirectShowcase: Boolean(body.isDirectShowcase || body.isShowcaseOrder),
      isShowcaseOrder: Boolean(body.isShowcaseOrder || body.isDirectShowcase),
      targetCreatorId: body.targetCreatorId || targetCreatorUuid || undefined,
      targetCreatorName: cleanText(body.targetCreatorName) || undefined,
      targetCreatorEmail: cleanText(body.targetCreatorEmail) || undefined,
      workPhotoUrl: safeWorkPhotoUrl || undefined,
      showcaseWorkId: cleanText(body.showcaseWorkId) || undefined,
    });

    const colorHex = normalizeColorHex(body.colorHex);
    const budgetStr = formatEuroDisplay(v.budgetEur);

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
      budget: budgetStr,
      notes: notesStr,
      status: cleanText(body.status) || 'open',
      file_name: v.fileName,
      maker_name: null,
    };

    const strictPayload: Record<string, any> = {
      ...basePayload,
      request_id: v.id,
      client_id: authUser.id,
      maker_id: targetCreatorUuid,
    };

    const { error: insErr } = await insertBroadcastRequestWithFallback({
      primaryDb: db,
      accessToken,
      strictRow: strictPayload,
      baseRow: basePayload,
    });

    if (insErr) {
      console.error('[API /api/requests] Broadcast DB insert failed:', {
        requestPath,
        code: insErr.code,
        message: insErr.message,
      });
      return NextResponse.json(
        {
          success: false,
          code: 'db_insert_failed',
          error: 'Impossibile salvare la richiesta su Supabase: ' + insErr.message,
          debug: { requestPath, dbCode: insErr.code },
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      id: v.id,
      kind: 'broadcast_request',
      request: strictPayload,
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
