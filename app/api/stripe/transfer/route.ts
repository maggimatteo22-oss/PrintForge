import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe/stripeClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import {
  findMakerStripeAccount,
  isUuid,
  isValidEmail,
  isValidLiveStripeAccountId,
  parseBroadcastNotes,
  persistCreatorStripeConnectState,
  serializeMergedBroadcastNotes,
  summarizeStripeConnectAccount,
} from '@/lib/stripe/escrowState';

/**
 * Executes Stripe Connect automated transfer upon Step 4 Escrow Delivery & Release.
 * Security Gate: Strictly blocks transfer unless Stripe Connect confirms the creator's
 * bank account and KYC are verified (`payout_verified === true` and `payouts_enabled === true`).
 *
 * Applies tiered platform take-rate:
 * - 15% for orders up to €250
 * - 10% for orders between €250 and €1500
 * - 7% for orders over €1500
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { orderId, amountCents, makerStripeAccountId, makerUserId, makerEmail, makerName } = body;

    if (!orderId || !amountCents) {
      return NextResponse.json(
        { error: 'Parametri mancanti: orderId e amountCents sono obbligatori.' },
        { status: 400 }
      );
    }

    // 1. Authenticate caller via Supabase Bearer JWT / SSR cookie
    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage: 'Autenticazione richiesta per autorizzare il rilascio fondi Escrow.',
    });
    const authUser = authRes.user;
    if (!authUser || authRes.error) {
      return NextResponse.json(
        { error: authRes.error, code: authRes.code },
        { status: authRes.status }
      );
    }

    const numericAmountCents = Math.round(Number(amountCents));
    if (!Number.isFinite(numericAmountCents) || numericAmountCents < 50) {
      return NextResponse.json(
        { error: 'Importo del trasferimento non valido (minimo €0,50).' },
        { status: 400 }
      );
    }

    // 2. Reject mock / test hardcoded Stripe Connect IDs (never pay unverified or dummy accounts)
    if (makerStripeAccountId && !isValidLiveStripeAccountId(makerStripeAccountId)) {
      return NextResponse.json(
        {
          error:
            'Trasferimento bloccato: identificativo conto Stripe non valido o di test fittizio. Il Creator deve completare la verifica reale su Stripe Connect.',
          code: 'INVALID_STRIPE_ACCOUNT',
          payout_verified: false,
          payouts_enabled: false,
        },
        { status: 403 }
      );
    }

    // 3. Load canonical order record from Supabase to resolve authoritative maker & verify escrow state
    let resolvedMakerUserId = typeof makerUserId === 'string' ? makerUserId.trim() : '';
    let resolvedMakerEmail = isValidEmail(makerEmail) ? makerEmail.toLowerCase().trim() : '';
    let resolvedMakerName = typeof makerName === 'string' ? makerName.trim() : '';
    let orderMeta: Record<string, any> = {};
    let existingOrderRow: any = null;

    const { data: reqRow } = await supabaseAdmin
      .from('broadcast_requests')
      .select('*')
      .eq('id', String(orderId).trim())
      .maybeSingle();

    if (reqRow) {
      existingOrderRow = reqRow;
      orderMeta = parseBroadcastNotes(reqRow.notes).meta || {};
      resolvedMakerUserId = reqRow.maker_id || orderMeta.makerUserId || resolvedMakerUserId;
      resolvedMakerEmail = orderMeta.makerEmail || resolvedMakerEmail;
      resolvedMakerName = reqRow.maker_name || orderMeta.makerName || resolvedMakerName;

      // Verify caller is authorized participant on this job (client or assigned maker)
      const callerEmail = authUser.email.toLowerCase().trim();
      const isParticipant =
        reqRow.client_id === authUser.id ||
        reqRow.maker_id === authUser.id ||
        (reqRow.client_email && reqRow.client_email.toLowerCase().trim() === callerEmail) ||
        (orderMeta.makerEmail && String(orderMeta.makerEmail).toLowerCase().trim() === callerEmail);

      if (!isParticipant) {
        return NextResponse.json(
          { error: 'Accesso negato: non risulti partecipante autorizzato su questo ordine.' },
          { status: 403 }
        );
      }

      if (orderMeta.stripeTransferId) {
        return NextResponse.json({
          success: true,
          alreadyTransferred: true,
          transferId: orderMeta.stripeTransferId,
          destination: orderMeta.makerStripeAccountId || null,
          payout_verified: true,
          payouts_enabled: true,
        });
      }
    } else if (isUuid(String(orderId))) {
      const { data: legacyOrder } = await supabaseAdmin
        .from('orders')
        .select('id, client_id, maker_id, maker:profiles!maker_id(stripe_account_id, email, full_name)')
        .eq('id', String(orderId).trim())
        .maybeSingle();

      if (legacyOrder) {
        resolvedMakerUserId = legacyOrder.maker_id || resolvedMakerUserId;
        resolvedMakerEmail = (legacyOrder as any).maker?.email || resolvedMakerEmail;
        resolvedMakerName = (legacyOrder as any).maker?.full_name || resolvedMakerName;
        if ((legacyOrder as any).maker?.stripe_account_id) {
          orderMeta.makerStripeAccountId = (legacyOrder as any).maker.stripe_account_id;
        }
        if (legacyOrder.client_id !== authUser.id && legacyOrder.maker_id !== authUser.id) {
          return NextResponse.json(
            { error: 'Accesso negato su questo ordine Escrow.' },
            { status: 403 }
          );
        }
      }
    }

    if (!orderMeta.makerStripeAccountId && isValidLiveStripeAccountId(makerStripeAccountId)) {
      orderMeta.makerStripeAccountId = makerStripeAccountId.trim();
    }

    // 4. Resolve Maker's real Stripe Connect account and check live verification status
    const resolved = await findMakerStripeAccount({
      makerUserId: resolvedMakerUserId || null,
      makerEmail: resolvedMakerEmail || null,
      makerName: resolvedMakerName || null,
      meta: orderMeta,
    });

    if (!resolved.stripeAccountId || !isValidLiveStripeAccountId(resolved.stripeAccountId)) {
      return NextResponse.json(
        {
          error:
            'Trasferimento fondi bloccato: il Creator non ha ancora collegato e verificato un conto Stripe Connect valido.',
          code: 'PAYOUT_ACCOUNT_MISSING',
          payout_verified: false,
          payouts_enabled: false,
        },
        { status: 403 }
      );
    }

    // 5. Retrieve live Stripe Connect account (Accounts v1/v2) to strictly verify `payouts_enabled` and KYC `details_submitted`
    const { retrieveConnectedAccountUnified } = await import('@/lib/stripe/accountsV2');
    const unifiedAccount = await retrieveConnectedAccountUnified(resolved.stripeAccountId, stripe);
    const summary = unifiedAccount.summary;

    await persistCreatorStripeConnectState({
      stripeAccountId: resolved.stripeAccountId,
      userId: resolvedMakerUserId || null,
      email: resolvedMakerEmail || null,
      summary,
    });

    // Also verify Supabase `profiles` verification flag if record exists
    let dbPayoutDenied = false;
    if (resolvedMakerUserId && isUuid(resolvedMakerUserId)) {
      try {
        const { data: prof } = await supabaseAdmin
          .from('profiles')
          .select('payout_verified, stripe_payouts_enabled')
          .eq('id', resolvedMakerUserId)
          .maybeSingle();
        if (prof && (prof.payout_verified === false || prof.stripe_payouts_enabled === false)) {
          dbPayoutDenied = true;
        }
      } catch {
        // Ignore if extended column not migrated yet (live Stripe summary above is already authoritative)
      }
    }

    if (
      !summary.payoutVerified ||
      !summary.payoutsEnabled ||
      !summary.transfersActive ||
      dbPayoutDenied
    ) {
      return NextResponse.json(
        {
          error:
            'Trasferimento bloccato: il conto Stripe Connect del Creator non è ancora verificato e attivo per i bonifici (payouts_enabled = false). Completa la verifica IBAN e KYC su Stripe.',
          code: 'PAYOUT_ACCOUNT_NOT_VERIFIED',
          payout_verified: summary.payoutVerified,
          payouts_enabled: summary.payoutsEnabled,
          details_submitted: summary.detailsSubmitted,
          requirements_due: summary.requirementsDue,
        },
        { status: 403 }
      );
    }

    // 6. Compute tiered platform take-rate
    const grossEur = numericAmountCents / 100;
    let takeRatePercent = 0.15;
    if (grossEur > 1500) {
      takeRatePercent = 0.07;
    } else if (grossEur > 250) {
      takeRatePercent = 0.10;
    }

    const platformFeeCents = Math.round(numericAmountCents * takeRatePercent);
    const creatorTransferCents = numericAmountCents - platformFeeCents;

    console.log(
      `[Stripe Escrow Release] Ordine: ${orderId} | Account: ${resolved.stripeAccountId} | Totale: €${grossEur.toFixed(2)} | Fee (${(takeRatePercent * 100).toFixed(0)}%): €${(platformFeeCents / 100).toFixed(2)} | Payout Creator: €${(creatorTransferCents / 100).toFixed(2)}`
    );

    const transfer = await stripe.transfers.create({
      amount: creatorTransferCents,
      currency: 'eur',
      destination: resolved.stripeAccountId,
      transfer_group: `ESCROW_ORDER_${orderId}`,
      metadata: {
        orderId: String(orderId),
        grossEur: grossEur.toFixed(2),
        feePercent: `${(takeRatePercent * 100).toFixed(0)}%`,
        platformFeeEur: (platformFeeCents / 100).toFixed(2),
        creatorPayoutEur: (creatorTransferCents / 100).toFixed(2),
        releaseTimestamp: new Date().toISOString(),
        makerId: resolvedMakerUserId || '',
      },
    });

    if (existingOrderRow) {
      await supabaseAdmin
        .from('broadcast_requests')
        .update({
          notes: serializeMergedBroadcastNotes(existingOrderRow.notes, {
            escrowReleased: true,
            escrowReleasedAt: new Date().toISOString(),
            stripeTransferId: transfer.id,
            makerStripeAccountId: resolved.stripeAccountId,
          }),
        })
        .eq('id', existingOrderRow.id);
    }

    try {
      const { sendOrderLifecycleEmails } = await import('@/lib/email/notifications');
      await sendOrderLifecycleEmails({
        eventType: 'escrow_released',
        orderId: String(orderId),
        requestRow: existingOrderRow || undefined,
        fallbackMakerEmail: resolvedMakerEmail || null,
        fallbackMakerName: resolvedMakerName || null,
        amountEur: creatorTransferCents / 100,
        appOrigin: req.headers.get('origin') || undefined,
      });
    } catch (mailErr: any) {
      console.error('[Stripe Escrow Release] Non-blocking email error:', mailErr);
    }

    return NextResponse.json({
      success: true,
      transferId: transfer.id,
      amountReleasedCents: creatorTransferCents,
      platformFeeCents,
      feePercent: takeRatePercent * 100,
      destination: resolved.stripeAccountId,
      payout_verified: true,
      payouts_enabled: true,
    });
  } catch (error: any) {
    console.error('Errore durante stripe.transfers.create:', error);
    return NextResponse.json(
      { error: error?.message || 'Errore durante il rilascio dei fondi Escrow su Stripe.' },
      { status: 500 }
    );
  }
}
