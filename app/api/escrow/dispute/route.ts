import { NextRequest, NextResponse } from 'next/server';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import { findOrderForEscrow } from '@/lib/stripe/escrowRelease';
import {
  broadcastEscrowRealtimeEvent,
  extractEscrowShippingAndDisputeState,
  serializeMergedBroadcastNotes,
  updateOrderRowResilient,
} from '@/lib/stripe/escrowState';
import { cleanText } from '@/lib/validation/orderValidation';

/**
 * POST /api/escrow/dispute
 * Opens an Escrow dispute (`status = 'disputed'`, `shipping_status = 'disputed'`)
 * exclusively by the authenticated buyer, locking any automatic release on delivery.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const orderId = cleanText(body?.orderId || body?.rfpId);
    const disputeReason =
      cleanText(body?.reason || body?.disputeReason) ||
      'Tolleranze dimensionali o non conformità rilevata dal cliente';

    if (!orderId) {
      return NextResponse.json(
        { success: false, error: 'ID ordine mancante.' },
        { status: 400 }
      );
    }

    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage:
        'Autenticazione richiesta per aprire una contestazione Escrow.',
    });
    if (!authRes.user || authRes.error) {
      return NextResponse.json(
        { success: false, error: authRes.error || 'Non autorizzato.', code: authRes.code },
        { status: authRes.status || 401 }
      );
    }

    const found = await findOrderForEscrow({ orderId });
    if (!found) {
      return NextResponse.json(
        { success: false, error: 'Ordine non trovato.', code: 'ORDER_NOT_FOUND' },
        { status: 404 }
      );
    }

    const { table, row } = found;
    const state = extractEscrowShippingAndDisputeState(row);
    const callerUid = authRes.user.id.toLowerCase();
    const callerEmail = authRes.user.email.toLowerCase().trim();
    const rowClientUid = String(row.client_id || state.meta.userId || '').toLowerCase();
    const rowClientEmail = String(row.client_email || state.meta.clientEmail || '')
      .toLowerCase()
      .trim();

    const isBuyer =
      (rowClientUid && rowClientUid === callerUid) ||
      (rowClientEmail && rowClientEmail === callerEmail);

    if (!isBuyer) {
      return NextResponse.json(
        {
          success: false,
          code: 'ONLY_BUYER_CAN_DISPUTE',
          error: 'Solo il cliente acquirente può aprire una contestazione su questo ordine.',
        },
        { status: 403 }
      );
    }

    if (state.stripeTransferId) {
      return NextResponse.json(
        {
          success: false,
          code: 'ESCROW_ALREADY_RELEASED',
          error:
            'I fondi Escrow sono già stati trasferiti al Maker. Contatta il supporto per assistenza post-rilascio.',
        },
        { status: 409 }
      );
    }

    if (!state.isEscrowPaid) {
      return NextResponse.json(
        {
          success: false,
          code: 'ESCROW_NOT_PAID',
          error: 'Non puoi aprire una contestazione Escrow prima del pagamento Checkout.',
        },
        { status: 400 }
      );
    }

    const disputedAtIso = new Date().toISOString();
    const existingMessages = Array.isArray(state.meta.messages) ? [...state.meta.messages] : [];
    const disputeMsg = {
      id: `m-dispute-${Date.now()}`,
      requestId: orderId,
      senderRole: 'system',
      senderName: 'PrintForge Escrow Notice',
      createdAt: disputedAtIso,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      text: `Avviso di Sistema: Il cliente ha aperto una contestazione per "${disputeReason}". Rilascio Escrow sospeso e bloccato automaticamente fino a risoluzione.`,
    };
    existingMessages.push(disputeMsg);

    const updatedNotes =
      table === 'broadcast_requests'
        ? serializeMergedBroadcastNotes(row.notes, {
            isDisputed: true,
            disputeReason,
            disputedAt: disputedAtIso,
            shippingStatus: 'disputed',
            paymentStatus: 'disputed',
            messages: existingMessages,
          })
        : undefined;

    const { data: updatedRow, error: updErr } = await updateOrderRowResilient({
      table,
      orderId,
      payload: {
        status: 'disputed',
        shipping_status: 'disputed',
        disputed_at: disputedAtIso,
        dispute_reason: disputeReason,
        ...(table === 'broadcast_requests'
          ? {
              payment_status: 'disputed',
              notes: updatedNotes,
            }
          : {}),
      },
    });

    if (updErr) {
      return NextResponse.json(
        {
          success: false,
          error: `Errore salvataggio contestazione: ${updErr.message || 'DB error'}`,
        },
        { status: 500 }
      );
    }

    await broadcastEscrowRealtimeEvent('request_status_change', {
      requestId: orderId,
      rfpId: orderId,
      status: 'disputed',
      shippingStatus: 'disputed',
      isDisputed: true,
      disputeReason,
    });

    await broadcastEscrowRealtimeEvent('deal_chat_msg', {
      rfpId: orderId,
      requestId: orderId,
      message: disputeMsg,
    });

    return NextResponse.json({
      success: true,
      orderId,
      status: 'disputed',
      shippingStatus: 'disputed',
      disputedAt: disputedAtIso,
      disputeReason,
      row: updatedRow || row,
    });
  } catch (err: any) {
    console.error('[API /api/escrow/dispute] Errore:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Errore apertura contestazione Escrow.' },
      { status: 500 }
    );
  }
}
