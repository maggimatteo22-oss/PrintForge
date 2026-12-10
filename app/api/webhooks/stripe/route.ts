import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { stripe } from '@/lib/stripe/stripeClient';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { retrieveConnectedAccountUnified } from '@/lib/stripe/accountsV2';
import {
  buildOrderTransferGroup,
  isUuid,
  markBroadcastRequestPaidInEscrow,
  markBroadcastRequestRefunded,
  parseMoney,
  persistCreatorStripeConnectState,
  serializeMergedBroadcastNotes,
  summarizeStripeConnectAccount,
  updateOrderRowResilient,
} from '@/lib/stripe/escrowState';

async function handleCheckoutPaidEvent(session: Stripe.Checkout.Session) {
  const orderId = session.metadata?.orderId || session.metadata?.rfpId || '';
  if (!orderId) return;

  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id || null;

  const tableSource = session.metadata?.tableSource;
  const mfgEur = parseMoney(session.metadata?.manufacturingEur);
  const shipEur = parseMoney(session.metadata?.shippingEur);
  const feeEur = parseMoney(session.metadata?.stripeFeeEur);
  const makerPayoutEur = parseMoney(session.metadata?.makerPayoutAmountEur);
  const transferGroup =
    session.metadata?.transferGroup ||
    session.metadata?.escrowTransferGroup ||
    buildOrderTransferGroup(orderId);
  const escrowRoomId = session.metadata?.escrowRoomId || orderId;

  // 1. Update public.broadcast_requests (Canonical SPA table with Realtime sync)
  if (tableSource === 'broadcast_requests' || !isUuid(orderId)) {
    await markBroadcastRequestPaidInEscrow({
      orderId,
      sessionId: session.id,
      paymentIntentId,
      amountTotalCents: session.amount_total,
      paymentMethod: Array.isArray(session.payment_method_types)
        ? session.payment_method_types[0]
        : 'stripe',
      manufacturingEur: mfgEur > 0 ? mfgEur : null,
      shippingEur: session.metadata?.shippingEur !== undefined ? shipEur : null,
      stripeFeeEur: session.metadata?.stripeFeeEur !== undefined ? feeEur : null,
      makerPayoutAmount: makerPayoutEur > 0 ? makerPayoutEur : null,
      transferGroup,
      escrowRoomId,
      clientEmail:
        session.metadata?.clientEmail || session.customer_details?.email || null,
      makerName: session.metadata?.makerName || null,
      makerEmail: session.metadata?.makerEmail || null,
      makerUserId: session.metadata?.makerUserId || null,
    });
    return;
  }

  // 2. Fallback for UUID IDs (try broadcast_requests first, then legacy public.orders)
  const { data: broadcastFallback } = await supabaseAdmin
    .from('broadcast_requests')
    .select('id')
    .eq('id', orderId)
    .maybeSingle();

  if (broadcastFallback) {
    await markBroadcastRequestPaidInEscrow({
      orderId,
      sessionId: session.id,
      paymentIntentId,
      amountTotalCents: session.amount_total,
      manufacturingEur: mfgEur > 0 ? mfgEur : null,
      shippingEur: session.metadata?.shippingEur !== undefined ? shipEur : null,
      stripeFeeEur: session.metadata?.stripeFeeEur !== undefined ? feeEur : null,
      makerPayoutAmount: makerPayoutEur > 0 ? makerPayoutEur : null,
      transferGroup,
      escrowRoomId,
    });
    return;
  }

  await updateOrderRowResilient({
    table: 'orders',
    orderId,
    payload: {
      status: 'queued',
      escrow_paid: true,
      stripe_payment_intent_id: paymentIntentId,
      transfer_group: transferGroup,
      escrow_room_id: escrowRoomId,
      ...(makerPayoutEur > 0 ? { maker_payout_amount: makerPayoutEur } : {}),
      updated_at: new Date().toISOString(),
    },
  });
}

export async function POST(req: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = req.headers.get('stripe-signature');

  if (!webhookSecret || !signature) {
    return NextResponse.json(
      { error: 'Configurazione webhook Stripe mancante o firma assente' },
      { status: 400 }
    );
  }

  let event: Stripe.Event;
  try {
    const rawBody = await req.text();
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err: any) {
    console.error('[Stripe Webhook] Firma non valida:', err?.message);
    return NextResponse.json(
      { error: `Webhook Signature Error: ${err?.message || 'Invalid'}` },
      { status: 400 }
    );
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (
          event.type === 'checkout.session.async_payment_succeeded' ||
          session.payment_status === 'paid'
        ) {
          await handleCheckoutPaidEvent(session);
        }
        break;
      }

      case 'payment_intent.succeeded': {
        const pi = event.data.object as Stripe.PaymentIntent;
        const orderId = pi.metadata?.orderId || pi.metadata?.rfpId || '';
        if (orderId && (pi.metadata?.tableSource === 'broadcast_requests' || !isUuid(orderId))) {
          const mfgEur = parseMoney(pi.metadata?.manufacturingEur);
          const shipEur = parseMoney(pi.metadata?.shippingEur);
          const feeEur = parseMoney(pi.metadata?.stripeFeeEur);
          const makerPayoutEur = parseMoney(pi.metadata?.makerPayoutAmountEur);

          await markBroadcastRequestPaidInEscrow({
            orderId,
            paymentIntentId: pi.id,
            amountTotalCents: pi.amount_received || pi.amount,
            manufacturingEur: mfgEur > 0 ? mfgEur : null,
            shippingEur: pi.metadata?.shippingEur !== undefined ? shipEur : null,
            stripeFeeEur: pi.metadata?.stripeFeeEur !== undefined ? feeEur : null,
            makerPayoutAmount: makerPayoutEur > 0 ? makerPayoutEur : null,
            transferGroup:
              pi.transfer_group ||
              pi.metadata?.transferGroup ||
              buildOrderTransferGroup(orderId),
            escrowRoomId: pi.metadata?.escrowRoomId || orderId,
            clientEmail: pi.metadata?.clientEmail || pi.receipt_email || null,
            makerName: pi.metadata?.makerName || null,
            makerEmail: pi.metadata?.makerEmail || null,
            makerUserId: pi.metadata?.makerUserId || null,
          });
        }
        break;
      }

      case 'charge.dispute.created': {
        const dispute = event.data.object as Stripe.Dispute;
        const piId =
          typeof dispute.payment_intent === 'string'
            ? dispute.payment_intent
            : dispute.payment_intent?.id || null;
        if (piId) {
          const { data: row } = await supabaseAdmin
            .from('broadcast_requests')
            .select('*')
            .eq('stripe_payment_intent_id', piId)
            .maybeSingle();
          if (row && !row.stripe_transfer_id) {
            const disputedAtIso = new Date().toISOString();
            const reason = `Stripe Dispute (${dispute.reason || 'general'})`;
            const mergedNotes = serializeMergedBroadcastNotes(row.notes, {
              isDisputed: true,
              shippingStatus: 'disputed',
              paymentStatus: 'disputed',
              disputeReason: reason,
              disputedAt: disputedAtIso,
            });
            await updateOrderRowResilient({
              table: 'broadcast_requests',
              orderId: row.id,
              payload: {
                status: 'disputed',
                shipping_status: 'disputed',
                payment_status: 'disputed',
                disputed_at: disputedAtIso,
                dispute_reason: reason,
                notes: mergedNotes,
              },
            });
          }
        }
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        const paymentIntentId =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : charge.payment_intent?.id || null;
        const orderId = charge.metadata?.orderId || charge.metadata?.rfpId || null;

        await markBroadcastRequestRefunded({ orderId, paymentIntentId });

        if (paymentIntentId) {
          await supabaseAdmin
            .from('orders')
            .update({
              status: 'cancelled',
              updated_at: new Date().toISOString(),
            })
            .eq('stripe_payment_intent_id', paymentIntentId);
        }
        break;
      }

      case 'account.updated': {
        const account = event.data.object as Stripe.Account;
        let summary = summarizeStripeConnectAccount(account);
        try {
          const unified = await retrieveConnectedAccountUnified(account.id, stripe);
          summary = unified.summary;
        } catch {
          // Fallback to webhook event payload summary
        }
        await persistCreatorStripeConnectState({
          stripeAccountId: account.id,
          userId: account.metadata?.makerId || null,
          email: account.email || account.metadata?.email || null,
          summary,
        });
        break;
      }

      default: {
        // Legacy/custom escrow release event if emitted
        if ((event as any).type === 'order.release_escrow') {
          const obj = (event as any).data?.object || {};
          const orderId = obj.orderId || obj.rfpId || obj.id;
          if (orderId && isUuid(orderId)) {
            await supabaseAdmin
              .from('orders')
              .update({
                status: 'completed',
                escrow_released_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('id', orderId);
          } else if (orderId) {
            const { data: row } = await supabaseAdmin
              .from('broadcast_requests')
              .select('notes')
              .eq('id', orderId)
              .maybeSingle();
            if (row) {
              await supabaseAdmin
                .from('broadcast_requests')
                .update({
                  status: 'COMPLETATA E FONDI SVINCOLATI',
                  notes: serializeMergedBroadcastNotes(row.notes, {
                    isCompleted: true,
                    escrowReleased: true,
                    escrowReleasedAt: new Date().toISOString(),
                  }),
                })
                .eq('id', orderId);
            }
          }
        }
        break;
      }
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error('[Stripe Webhook] Errore elaborazione evento:', err);
    return NextResponse.json(
      { error: err?.message || 'Errore interno webhook Stripe' },
      { status: 500 }
    );
  }
}
