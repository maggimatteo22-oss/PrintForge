import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const action = String(body.action || '').trim().toLowerCase();

    if (action !== 'export' && action !== 'delete_account') {
      return NextResponse.json(
        { success: false, error: 'Azione GDPR non valida. Usa "export" o "delete_account".' },
        { status: 400 }
      );
    }

    const authRes = await authenticateSupabaseRequest(req, {
      fallbackToken: body?.accessToken,
      missingTokenMessage: 'Devi accedere al tuo account per esportare o cancellare i dati GDPR.',
    });

    if (authRes.error || !authRes.user) {
      return NextResponse.json(
        { success: false, error: authRes.error || 'Sessione non valida.', code: authRes.code },
        { status: authRes.status || 401 }
      );
    }

    const uid = authRes.user.id;
    const email = authRes.user.email.toLowerCase().trim();

    if (action === 'export') {
      const [profileRes, roleRes, clientReqsRes, makerReqsRes, chatRes] = await Promise.all([
        supabaseAdmin.from('profiles').select('*').eq('id', uid).maybeSingle(),
        supabaseAdmin.from('user_roles').select('*').eq('user_id', uid).maybeSingle(),
        supabaseAdmin.from('broadcast_requests').select('*').eq('client_id', uid).neq('status', 'SYSTEM_USER_PROFILE').order('created_at', { ascending: false }),
        supabaseAdmin.from('broadcast_requests').select('*').eq('maker_id', uid).neq('status', 'SYSTEM_USER_PROFILE').order('created_at', { ascending: false }),
        supabaseAdmin.from('deal_chat_messages').select('*').eq('sender_id', uid).order('created_at', { ascending: false }),
      ]);

      const requestsMap = new Map<string, any>();
      for (const row of [...(clientReqsRes.data || []), ...(makerReqsRes.data || [])]) {
        if (
          row &&
          row.id &&
          !String(row.id).startsWith('USER-PROFILE-') &&
          row.status !== 'SYSTEM_USER_PROFILE' &&
          !requestsMap.has(row.id)
        ) {
          requestsMap.set(row.id, row);
        }
      }

      const exportBundle = {
        exportedAt: new Date().toISOString(),
        gdprBasis: 'EU Regulation 2016/679 (Articles 15 & 20)',
        account: {
          id: uid,
          email,
          createdAt: authRes.user.created_at || null,
          userMetadata: authRes.user.user_metadata || {},
        },
        profile: profileRes.data || null,
        roleRecord: roleRes.data || null,
        broadcastRequests: Array.from(requestsMap.values()),
        sentChatMessages: chatRes.data || [],
      };

      return NextResponse.json({
        success: true,
        exportData: exportBundle,
      });
    }

    // action === 'delete_account'
    // 1. Check for active paid escrow orders that cannot be destructively wiped mid-transaction
    const [{ data: activeClientPaid }, { data: activeMakerPaid }] = await Promise.all([
      supabaseAdmin
        .from('broadcast_requests')
        .select('id, status, escrow_paid, payment_status')
        .eq('client_id', uid)
        .eq('escrow_paid', true),
      supabaseAdmin
        .from('broadcast_requests')
        .select('id, status, escrow_paid, payment_status')
        .eq('maker_id', uid)
        .eq('escrow_paid', true),
    ]);

    const blockingOrders = [...(activeClientPaid || []), ...(activeMakerPaid || [])].filter((row: any) => {
      const stUp = String(row?.status || '').toUpperCase();
      const isTerminal =
        row?.payment_status === 'refunded' ||
        stUp.includes('COMPLETAT') ||
        stUp.includes('CONSEGNAT') ||
        stUp.includes('SVINCOLAT') ||
        stUp.includes('RIMBORSAT') ||
        stUp.includes('CANCELLAT');
      return !isTerminal;
    });

    if (blockingOrders.length > 0) {
      return NextResponse.json(
        {
          success: false,
          code: 'active_escrow_orders',
          error:
            `Impossibile eliminare l'account mentre sono presenti ${blockingOrders.length} ordini con fondi in custodia Stripe Escrow ancora aperti (${blockingOrders.map((o: any) => o.id).join(', ')}). Completa o risolvi prima gli ordini in corso.`,
        },
        { status: 409 }
      );
    }

    // 2. Delete user-owned open/completed records & detach chat author IDs before removing Auth user
    await Promise.allSettled([
      supabaseAdmin.from('deal_chat_messages').delete().eq('sender_id', uid),
      supabaseAdmin.from('broadcast_requests').delete().eq('client_id', uid).eq('escrow_paid', false),
      supabaseAdmin.from('broadcast_requests').update({ maker_id: null }).eq('maker_id', uid),
      supabaseAdmin.from('user_roles').delete().eq('user_id', uid),
      supabaseAdmin.from('profiles').delete().eq('id', uid),
    ]);

    // 3. Delete user from Supabase Auth
    const { error: deleteAuthErr } = await supabaseAdmin.auth.admin.deleteUser(uid);
    if (deleteAuthErr) {
      console.error('[GDPR Delete Account Error]:', deleteAuthErr.message);
      return NextResponse.json(
        {
          success: false,
          error: `Errore durante l'eliminazione dell'account Auth: ${deleteAuthErr.message}`,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      deletedUserId: uid,
      deletedEmail: email,
    });
  } catch (err: any) {
    console.error('[API /api/gdpr] Fatal error:', err?.message || err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Errore interno elaborazione richiesta GDPR.' },
      { status: 500 }
    );
  }
}
