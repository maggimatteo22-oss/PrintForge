import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { stripe } from '@/lib/stripe/stripeClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  createUserScopedSupabaseClient,
  getSupabasePublicConfig,
} from '@/lib/supabase/serverAuth';
import {
  buildOrderTransferGroup,
  computeEscrowFinancialSplit,
  isUuid,
  isValidEmail,
  markBroadcastRequestPaidInEscrow,
  parseBroadcastNotes,
  parseMoney,
  updateOrderRowResilient,
  serializeMergedBroadcastNotes,
} from '@/lib/stripe/escrowState';
import {
  cleanText,
  validateCheckoutPaymentPayload,
  validateShippingAddress,
} from '@/lib/validation/orderValidation';

function resolveOrigin(req: NextRequest, returnOrigin?: unknown): string {
  if (typeof returnOrigin === 'string' && returnOrigin.trim()) {
    try {
      const parsed = new URL(returnOrigin.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin.replace(/\/$/, '');
      }
    } catch {
      // Ignore malformed returnOrigin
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

function getRequestedPaymentMethodTypes(
  paymentMethod?: unknown
): Stripe.Checkout.SessionCreateParams.PaymentMethodType[] {
  const pm = String(paymentMethod || '').toLowerCase();
  if (pm.includes('sepa')) return ['card', 'sepa_debit'];
  if (pm.includes('klarna')) return ['card', 'klarna'];
  return ['card'];
}

async function createSessionWithSafePaymentMethods(
  params: Stripe.Checkout.SessionCreateParams
): Promise<Stripe.Checkout.Session> {
  try {
    return await stripe.checkout.sessions.create(params);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    const isPmError =
      msg.includes('payment_method_types') ||
      msg.includes('payment method type') ||
      err?.param === 'payment_method_types';
    if (
      isPmError &&
      Array.isArray(params.payment_method_types) &&
      params.payment_method_types.length > 1
    ) {
      return await stripe.checkout.sessions.create({
        ...params,
        payment_method_types: ['card'],
      });
    }
    throw err;
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      orderId,
      clientId,
      clientEmail,
      makerName,
      makerEmail,
      makerUserId,
      title,
      material,
      dimensions,
      manufacturingEur,
      shippingEur,
      stripeFeeEur,
      totalAmountCents,
      paymentMethod,
      paymentValidation,
      shippingAddress,
      accessToken,
      returnOrigin,
    } = body || {};

    if (!orderId || typeof orderId !== 'string') {
      return NextResponse.json(
        { error: 'orderId mancante per avviare il Checkout Stripe Escrow.' },
        { status: 400 }
      );
    }

    const paymentCheck = validateCheckoutPaymentPayload(paymentMethod, paymentValidation);
    if (!paymentCheck.valid) {
      return NextResponse.json(
        {
          error:
            paymentCheck.firstErrorMessage ||
            'Compila prima tutti i dati del metodo di pagamento selezionato.',
          code: 'validation_error',
          fieldErrors: paymentCheck.errors,
        },
        { status: 400 }
      );
    }

    const authHeader = req.headers.get('authorization') || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const effectiveToken = bearerToken || cleanText(accessToken);
    const { hasUsableServiceKey } = getSupabasePublicConfig();
    const db =
      (hasUsableServiceKey
        ? supabaseAdmin
        : createUserScopedSupabaseClient(effectiveToken)) || supabaseAdmin;

    const origin = resolveOrigin(req, returnOrigin);

    // 1. Lookup canonical broadcast_requests row first
    const { data: broadcastReq, error: bErr } = await db
      .from('broadcast_requests')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();

    if (bErr) {
      return NextResponse.json(
        { error: 'Errore lettura richiesta da Supabase: ' + bErr.message },
        { status: 500 }
      );
    }

    if (broadcastReq) {
      const parsedNotes = parseBroadcastNotes(broadcastReq.notes);
      const meta = parsedNotes.meta || {};
      const stUpper = String(broadcastReq.status || '').toUpperCase();

      // Strict server-side ownership verification when auth header or client_id is present
      let verifiedCallerUid: string | null = null;
      let verifiedCallerEmail: string | null = null;
      if (effectiveToken) {
        const { data: authData } = await db.auth.getUser(effectiveToken);
        verifiedCallerUid = authData?.user?.id || null;
        verifiedCallerEmail = authData?.user?.email?.toLowerCase().trim() || null;
      }

      const rowClientId = broadcastReq.client_id || (isUuid(meta.userId) ? String(meta.userId) : null);
      if (verifiedCallerUid && rowClientId && verifiedCallerUid !== rowClientId) {
        return NextResponse.json(
          { error: 'Accesso negato: questa richiesta appartiene a un altro account.' },
          { status: 403 }
        );
      }
      if (
        !verifiedCallerUid &&
        rowClientId &&
        clientId &&
        String(clientId) !== String(rowClientId)
      ) {
        return NextResponse.json(
          { error: 'Accesso negato: utente non corrispondente al proprietario della richiesta.' },
          { status: 403 }
        );
      }
      if (
        verifiedCallerEmail &&
        broadcastReq.client_email &&
        !rowClientId &&
        verifiedCallerEmail !== String(broadcastReq.client_email).toLowerCase().trim()
      ) {
        return NextResponse.json(
          { error: 'Accesso negato: email utente non corrispondente al proprietario.' },
          { status: 403 }
        );
      }

      const isAccepted = Boolean(
        meta.isAccepted === true ||
          broadcastReq.maker_id ||
          (broadcastReq.maker_name &&
            broadcastReq.maker_name !== 'PrintForge Maker Pool' &&
            broadcastReq.maker_name !== 'Printed Maker Pool') ||
          (makerName && makerName !== 'PrintForge Maker Pool' && makerName !== 'Printed Maker Pool') ||
          meta.makerName ||
          meta.makerEmail ||
          meta.makerUserId ||
          stUpper.includes('ACCETTAT') ||
          stUpper.includes('LAVORAZIONE') ||
          stUpper.includes('PRODUZIONE') ||
          stUpper.includes('PRODUCTION')
      );

      if (!isAccepted) {
        return NextResponse.json(
          {
            error:
              'La richiesta deve essere prima presa in carico da un Creator/Maker prima di avviare il Checkout Escrow.',
          },
          { status: 400 }
        );
      }

      const alreadyPaid = Boolean(
        (broadcastReq.escrow_paid === true ||
          broadcastReq.payment_status === 'paid_in_escrow' ||
          meta.escrowPaid === true ||
          meta.paymentStatus === 'paid_in_escrow' ||
          stUpper.includes('PAGATA IN ESCROW') ||
          (broadcastReq.stripe_payment_intent_id &&
            String(broadcastReq.stripe_payment_intent_id).startsWith('pi_'))) &&
          meta.paymentStatus !== 'refunded' &&
          !stUpper.includes('RIMBORSAT')
      );

      if (alreadyPaid) {
        return NextResponse.json(
          { error: 'Questa richiesta risulta già pagata in Escrow.', alreadyPaid: true },
          { status: 409 }
        );
      }

      const effectiveClientEmail =
        (isValidEmail(clientEmail) ? String(clientEmail).trim() : null) ||
        (isValidEmail(broadcastReq.client_email)
          ? String(broadcastReq.client_email).trim()
          : null) ||
        (isValidEmail(meta.clientEmail) ? String(meta.clientEmail).trim() : null);

      const effectiveMakerName =
        (typeof makerName === 'string' && makerName.trim()) ||
        broadcastReq.maker_name ||
        meta.makerName ||
        'Maker Certificato Printed';

      const effectiveMakerEmail =
        (isValidEmail(makerEmail) ? String(makerEmail).trim() : null) ||
        (isValidEmail(meta.makerEmail) ? String(meta.makerEmail).trim() : null);

      const effectiveMakerUserId =
        (typeof makerUserId === 'string' && makerUserId.trim()) ||
        (typeof meta.makerUserId === 'string' ? meta.makerUserId : null);

      const mfgEur =
        parseMoney(manufacturingEur) > 0
          ? parseMoney(manufacturingEur)
          : parseMoney(meta.manufacturingEur) > 0
          ? parseMoney(meta.manufacturingEur)
          : parseMoney(broadcastReq.budget);

      const shipEur =
        shippingEur !== undefined && shippingEur !== null
          ? parseMoney(shippingEur)
          : parseMoney(meta.shippingEur);

      const feeEur =
        stripeFeeEur !== undefined && stripeFeeEur !== null
          ? parseMoney(stripeFeeEur)
          : parseMoney(meta.stripeFeeEur);

      const rawCalcCents = Math.round((mfgEur + shipEur + feeEur) * 100);
      const requestedCents = Number.isFinite(Number(totalAmountCents))
        ? Math.round(Number(totalAmountCents))
        : 0;

      const finalTotalCents =
        rawCalcCents >= 50
          ? requestedCents >= 50 && Math.abs(requestedCents - rawCalcCents) <= 5
            ? requestedCents
            : rawCalcCents
          : requestedCents;

      if (finalTotalCents < 50) {
        return NextResponse.json(
          {
            error:
              'Importo minimo per il checkout Stripe Escrow non raggiunto (min €0,50).',
          },
          { status: 400 }
        );
      }

      const effectiveTitle =
        cleanText(title) || cleanText(broadcastReq.title);
      const effectiveMaterial =
        cleanText(material) || cleanText(broadcastReq.material);
      const effectiveDimensions =
        cleanText(dimensions) || cleanText(broadcastReq.dimensions);

      if (!effectiveTitle || !effectiveMaterial) {
        return NextResponse.json(
          {
            error: 'Dati tecnici della commessa incompleti (titolo o materiale mancante).',
            code: 'validation_error',
          },
          { status: 400 }
        );
      }

      const bodyShip =
        shippingAddress && typeof shippingAddress === 'object'
          ? (shippingAddress as Record<string, unknown>)
          : {};
      const shipCheck = validateShippingAddress(
        {
          name: bodyShip.name ?? meta.shippingName ?? broadcastReq.client_name,
          street: bodyShip.street ?? meta.shippingStreet,
          city: bodyShip.city ?? meta.shippingCity,
          cap: bodyShip.cap ?? meta.shippingCap,
          prov: bodyShip.prov ?? meta.shippingProv,
          phone: bodyShip.phone ?? meta.shippingPhone,
          country: bodyShip.country ?? meta.shippingCountry ?? 'IT',
          notes: bodyShip.notes ?? meta.shippingNotes,
        },
        {
          name: 'checkoutShipName',
          street: 'checkoutShipStreet',
          city: 'checkoutShipCity',
          cap: 'checkoutShipCap',
          prov: 'checkoutShipProv',
          phone: 'checkoutShipPhone',
        }
      );

      if (!shipCheck.valid || !shipCheck.value) {
        return NextResponse.json(
          {
            error:
              shipCheck.firstErrorMessage ||
              "Compila prima l'indirizzo di spedizione completo prima di pagare.",
            code: 'validation_error',
            fieldErrors: shipCheck.errors,
          },
          { status: 400 }
        );
      }
      const verifiedShip = shipCheck.value;

      const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
      let mfgCents =
        mfgEur > 0 ? Math.round(mfgEur * 100) : finalTotalCents;
      const shipCents = mfgEur > 0 && shipEur > 0 ? Math.round(shipEur * 100) : 0;
      const feeCents = mfgEur > 0 && feeEur > 0 ? Math.round(feeEur * 100) : 0;

      const sumSplit = mfgCents + shipCents + feeCents;
      if (sumSplit !== finalTotalCents && mfgCents + (finalTotalCents - sumSplit) > 0) {
        mfgCents += finalTotalCents - sumSplit;
      }

      lineItems.push({
        price_data: {
          currency: 'eur',
          product_data: {
            name: `Printed Escrow #${orderId} — ${effectiveTitle}`,
            description: `Materiale: ${effectiveMaterial}${
              effectiveDimensions ? ` · Misure: ${effectiveDimensions}` : ''
            } · Creator: ${effectiveMakerName}`,
          },
          unit_amount: mfgCents,
        },
        quantity: 1,
      });

      if (shipCents > 0) {
        lineItems.push({
          price_data: {
            currency: 'eur',
            product_data: {
              name: 'Spedizione Assicurata Corriere Tracciato',
              description: `Logistica Packlink PRO per commessa ${orderId}`,
            },
            unit_amount: shipCents,
          },
          quantity: 1,
        });
      }

      if (feeCents > 0) {
        lineItems.push({
          price_data: {
            currency: 'eur',
            product_data: {
              name: 'Protezione Escrow & Elaborazione Pagamento',
              description: 'Fondi custoditi in garanzia fino al collaudo 3 foto e ritiro',
            },
            unit_amount: feeCents,
          },
          quantity: 1,
        });
      }

      const escrowRoomId = String(orderId);
      const transferGroup = buildOrderTransferGroup(orderId);
      const escrowSplit = computeEscrowFinancialSplit({
        manufacturingEur: mfgEur > 0 ? mfgEur : finalTotalCents / 100,
        shippingEur: shipEur,
        stripeFeeEur: feeEur,
        grossPaidCents: finalTotalCents,
      });

      const sharedMetadata: Record<string, string> = {
        orderId: String(orderId),
        rfpId: String(orderId),
        escrowRoomId,
        transferGroup,
        escrowTransferGroup: transferGroup,
        tableSource: 'broadcast_requests',
        clientId: String(clientId || meta.userId || ''),
        clientEmail: String(effectiveClientEmail || ''),
        makerName: String(effectiveMakerName || ''),
        makerEmail: String(effectiveMakerEmail || ''),
        makerUserId: String(effectiveMakerUserId || ''),
        manufacturingEur: escrowSplit.manufacturingEur.toFixed(2),
        shippingEur: escrowSplit.shippingEur.toFixed(2),
        stripeFeeEur: escrowSplit.stripeFeeEur.toFixed(2),
        platformFeeEur: escrowSplit.platformFeeEur.toFixed(2),
        makerPayoutAmountEur: escrowSplit.makerPayoutEur.toFixed(2),
        makerPayoutAmountCents: String(escrowSplit.makerPayoutCents),
        totalEur: (finalTotalCents / 100).toFixed(2),
      };

      // Separate Charges and Transfers: collect 100% on PrintForge platform account
      // with `transfer_group` linked to order / escrow_room_id. Transfer to Maker executes
      // exclusively via server-side release once shipping_status === 'delivered'.
      const paymentIntentData: Stripe.Checkout.SessionCreateParams.PaymentIntentData =
        {
          transfer_group: transferGroup,
          metadata: sharedMetadata,
        };

      const sessionParams: Stripe.Checkout.SessionCreateParams = {
        mode: 'payment',
        payment_method_types: getRequestedPaymentMethodTypes(paymentMethod),
        line_items: lineItems,
        payment_intent_data: paymentIntentData,
        metadata: sharedMetadata,
        success_url: `${origin}/?stripe_payment=success&rfp_id=${encodeURIComponent(
          orderId
        )}&session_id={CHECKOUT_SESSION_ID}#client-request`,
        cancel_url: `${origin}/?stripe_payment=cancelled&rfp_id=${encodeURIComponent(
          orderId
        )}#client-request`,
      };

      if (effectiveClientEmail) {
        sessionParams.customer_email = effectiveClientEmail;
      }

      const session = await createSessionWithSafePaymentMethods(sessionParams);

      // Persist pending checkout, transfer_group, maker_payout_amount & shipping metadata (not paid yet)
      const pendingNotes = serializeMergedBroadcastNotes(broadcastReq.notes, {
        paymentStatus: 'checkout_pending',
        stripeCheckoutSessionId: session.id,
        escrowRoomId,
        transferGroup,
        pendingManufacturingEur: escrowSplit.manufacturingEur,
        pendingShippingEur: escrowSplit.shippingEur,
        pendingStripeFeeEur: escrowSplit.stripeFeeEur,
        pendingMakerPayoutEur: escrowSplit.makerPayoutEur,
        makerPayoutAmount: escrowSplit.makerPayoutEur,
        makerPayoutCents: escrowSplit.makerPayoutCents,
        pendingTotalEur: Number((finalTotalCents / 100).toFixed(2)),
        paymentMethod: paymentMethod ? String(paymentMethod) : undefined,
        shippingName: verifiedShip.name,
        shippingStreet: verifiedShip.street,
        shippingCity: verifiedShip.city,
        shippingCap: verifiedShip.cap,
        shippingProv: verifiedShip.prov,
        shippingPhone: verifiedShip.phone,
        shippingCountry: verifiedShip.country,
        shippingNotes: verifiedShip.notes || undefined,
        shippingFull: verifiedShip.full,
      });

      await updateOrderRowResilient({
        table: 'broadcast_requests',
        orderId,
        payload: {
          notes: pendingNotes,
          client_city: `${verifiedShip.city} (${verifiedShip.prov})`,
          escrow_room_id: escrowRoomId,
          transfer_group: transferGroup,
          maker_payout_amount: escrowSplit.makerPayoutEur,
        },
      });

      return NextResponse.json({
        success: true,
        checkoutUrl: session.url,
        sessionId: session.id,
        amountTotalCents: finalTotalCents,
      });
    }

    // 2. Fallback: legacy public.orders UUID flow
    if (isUuid(orderId)) {
      const { data: order, error: orderErr } = await db
        .from('orders')
        .select(
          '*, maker:profiles!maker_id(stripe_account_id, full_name), client:profiles!client_id(email)'
        )
        .eq('id', orderId)
        .maybeSingle();

      if (orderErr || !order) {
        return NextResponse.json(
          { error: 'Ordine non trovato nel database' },
          { status: 404 }
        );
      }

      const bodyShip =
        shippingAddress && typeof shippingAddress === 'object'
          ? (shippingAddress as Record<string, unknown>)
          : {};
      const orderShip =
        (order as any).shipping_address &&
        typeof (order as any).shipping_address === 'object'
          ? ((order as any).shipping_address as Record<string, unknown>)
          : {};
      const legacyShipCheck = validateShippingAddress(
        {
          name: bodyShip.name ?? orderShip.name ?? (order as any).client_name,
          street: bodyShip.street ?? orderShip.street ?? (order as any).shipping_street,
          city: bodyShip.city ?? orderShip.city ?? (order as any).client_city,
          cap: bodyShip.cap ?? orderShip.cap ?? (order as any).shipping_cap,
          prov: bodyShip.prov ?? orderShip.prov ?? (order as any).shipping_prov ?? 'IT',
          phone: bodyShip.phone ?? orderShip.phone,
        },
        {
          name: 'checkoutShipName',
          street: 'checkoutShipStreet',
          city: 'checkoutShipCity',
          cap: 'checkoutShipCap',
          prov: 'checkoutShipProv',
          phone: 'checkoutShipPhone',
        }
      );
      if (!legacyShipCheck.valid) {
        return NextResponse.json(
          {
            error:
              legacyShipCheck.firstErrorMessage ||
              "Compila prima l'indirizzo di spedizione completo.",
            code: 'validation_error',
            fieldErrors: legacyShipCheck.errors,
          },
          { status: 400 }
        );
      }

      const totalCents =
        Number(order.price_total_cents) ||
        Math.round(Number(totalAmountCents) || 0);
      if (totalCents < 50) {
        return NextResponse.json(
          { error: 'Importo ordine non valido' },
          { status: 400 }
        );
      }

      const legacyTransferGroup = buildOrderTransferGroup(order.id);
      const legacyMakerCents =
        Number((order as any).price_maker_cents) > 0
          ? Number((order as any).price_maker_cents)
          : Math.max(
              1,
              totalCents -
                (Number((order as any).application_fee_cents) ||
                  Math.round(totalCents * 0.15))
            );
      const legacyMakerPayoutEur = Number((legacyMakerCents / 100).toFixed(2));

      // Separate Charges and Transfers: hold full payment on PrintForge platform account
      const paymentIntentData: Stripe.Checkout.SessionCreateParams.PaymentIntentData =
        {
          transfer_group: legacyTransferGroup,
          metadata: {
            orderId: order.id,
            escrowRoomId: order.id,
            transferGroup: legacyTransferGroup,
            tableSource: 'orders',
            clientId: clientId || order.client_id || '',
            makerPayoutAmountEur: legacyMakerPayoutEur.toFixed(2),
            makerPayoutAmountCents: String(legacyMakerCents),
          },
        };

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        payment_method_types: ['card'],
        customer_email:
          (isValidEmail(clientEmail) ? String(clientEmail) : null) ||
          (order as any).client?.email ||
          undefined,
        line_items: [
          {
            price_data: {
              currency: 'eur',
              product_data: {
                name: `Printed Ordine #${String(order.id).slice(0, 8)} — ${order.file_name}`,
                description: `Materiale: ${order.material_selected}`,
              },
              unit_amount: totalCents,
            },
            quantity: 1,
          },
        ],
        payment_intent_data: paymentIntentData,
        metadata: {
          orderId: order.id,
          tableSource: 'orders',
          clientId: clientId || order.client_id || '',
        },
        success_url: `${origin}/?stripe_payment=success&rfp_id=${encodeURIComponent(
          order.id
        )}&session_id={CHECKOUT_SESSION_ID}#client-request`,
        cancel_url: `${origin}/?stripe_payment=cancelled&rfp_id=${encodeURIComponent(
          order.id
        )}#client-request`,
      });

      return NextResponse.json({
        success: true,
        checkoutUrl: session.url,
        sessionId: session.id,
        amountTotalCents: totalCents,
      });
    }

    return NextResponse.json(
      { error: 'Richiesta non trovata su Supabase (' + orderId + ')' },
      { status: 404 }
    );
  } catch (err: any) {
    console.error('[Stripe Checkout API] Errore:', err);
    return NextResponse.json(
      { error: err?.message || 'Errore creazione sessione Stripe Checkout' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const sessionId = req.nextUrl.searchParams.get('session_id')?.trim();
    const rfpIdParam = req.nextUrl.searchParams.get('rfp_id')?.trim();

    if (!sessionId) {
      return NextResponse.json(
        { error: 'Parametro session_id mancante' },
        { status: 400 }
      );
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent'],
    });

    const resolvedOrderId =
      session.metadata?.orderId || session.metadata?.rfpId || rfpIdParam || '';

    if (
      rfpIdParam &&
      session.metadata?.orderId &&
      session.metadata.orderId !== rfpIdParam
    ) {
      return NextResponse.json(
        { error: 'Sessione Stripe non corrispondente alla richiesta indicata' },
        { status: 403 }
      );
    }

    const paymentIntentObj =
      typeof session.payment_intent === 'object' && session.payment_intent
        ? (session.payment_intent as Stripe.PaymentIntent)
        : null;
    const paymentIntentId = paymentIntentObj
      ? paymentIntentObj.id
      : typeof session.payment_intent === 'string'
      ? session.payment_intent
      : null;

    const isPaid =
      session.payment_status === 'paid' ||
      paymentIntentObj?.status === 'succeeded' ||
      paymentIntentObj?.status === 'requires_capture';

    if (!isPaid) {
      return NextResponse.json({
        success: true,
        paid: false,
        paymentStatus: session.payment_status,
        orderId: resolvedOrderId,
      });
    }

    let updatedRow: any = null;

    if (resolvedOrderId && !isUuid(resolvedOrderId)) {
      const mfgEur = parseMoney(session.metadata?.manufacturingEur);
      const shipEur = parseMoney(session.metadata?.shippingEur);
      const feeEur = parseMoney(session.metadata?.stripeFeeEur);
      const makerPayoutMeta = parseMoney(session.metadata?.makerPayoutAmountEur);

      const res = await markBroadcastRequestPaidInEscrow({
        orderId: resolvedOrderId,
        sessionId: session.id,
        paymentIntentId,
        amountTotalCents: session.amount_total,
        manufacturingEur: mfgEur > 0 ? mfgEur : null,
        shippingEur: session.metadata?.shippingEur !== undefined ? shipEur : null,
        stripeFeeEur: session.metadata?.stripeFeeEur !== undefined ? feeEur : null,
        makerPayoutAmount: makerPayoutMeta > 0 ? makerPayoutMeta : null,
        transferGroup:
          session.metadata?.transferGroup ||
          paymentIntentObj?.transfer_group ||
          buildOrderTransferGroup(resolvedOrderId),
        escrowRoomId: session.metadata?.escrowRoomId || resolvedOrderId,
        clientEmail: session.metadata?.clientEmail || session.customer_details?.email,
        makerName: session.metadata?.makerName,
        makerEmail: session.metadata?.makerEmail,
        makerUserId: session.metadata?.makerUserId,
      });
      updatedRow = res.row || null;
    } else if (resolvedOrderId && isUuid(resolvedOrderId)) {
      const { data: broadcastFallback } = await supabaseAdmin
        .from('broadcast_requests')
        .select('id')
        .eq('id', resolvedOrderId)
        .maybeSingle();

      if (broadcastFallback) {
        const mfgEur = parseMoney(session.metadata?.manufacturingEur);
        const shipEur = parseMoney(session.metadata?.shippingEur);
        const feeEur = parseMoney(session.metadata?.stripeFeeEur);
        const makerPayoutMeta = parseMoney(session.metadata?.makerPayoutAmountEur);
        const res = await markBroadcastRequestPaidInEscrow({
          orderId: resolvedOrderId,
          sessionId: session.id,
          paymentIntentId,
          amountTotalCents: session.amount_total,
          manufacturingEur: mfgEur > 0 ? mfgEur : null,
          shippingEur: session.metadata?.shippingEur !== undefined ? shipEur : null,
          stripeFeeEur: session.metadata?.stripeFeeEur !== undefined ? feeEur : null,
          makerPayoutAmount: makerPayoutMeta > 0 ? makerPayoutMeta : null,
          transferGroup:
            session.metadata?.transferGroup ||
            paymentIntentObj?.transfer_group ||
            buildOrderTransferGroup(resolvedOrderId),
          escrowRoomId: session.metadata?.escrowRoomId || resolvedOrderId,
          clientEmail: session.metadata?.clientEmail || session.customer_details?.email,
          makerName: session.metadata?.makerName,
          makerEmail: session.metadata?.makerEmail,
          makerUserId: session.metadata?.makerUserId,
        });
        updatedRow = res.row || null;
      } else {
        const legacyMakerPayoutEur = parseMoney(session.metadata?.makerPayoutAmountEur);
        await updateOrderRowResilient({
          table: 'orders',
          orderId: resolvedOrderId,
          payload: {
            status: 'queued',
            escrow_paid: true,
            stripe_payment_intent_id: paymentIntentId,
            transfer_group:
              session.metadata?.transferGroup ||
              paymentIntentObj?.transfer_group ||
              buildOrderTransferGroup(resolvedOrderId),
            escrow_room_id: session.metadata?.escrowRoomId || resolvedOrderId,
            ...(legacyMakerPayoutEur > 0 ? { maker_payout_amount: legacyMakerPayoutEur } : {}),
            updated_at: new Date().toISOString(),
          },
        });
      }
    }

    return NextResponse.json({
      success: true,
      paid: true,
      orderId: resolvedOrderId,
      paymentIntentId,
      amountTotalCents: session.amount_total,
      row: updatedRow,
    });
  } catch (err: any) {
    console.error('[Stripe Checkout Verify GET] Errore:', err);
    return NextResponse.json(
      { error: err?.message || 'Errore verifica sessione Stripe' },
      { status: 500 }
    );
  }
}
