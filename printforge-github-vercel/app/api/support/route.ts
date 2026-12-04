import { NextRequest, NextResponse } from 'next/server';
import { isValidRealEmail, sendViaNodemailer, resolveAppOrigin } from '@/lib/email/notifications';
import { authenticateSupabaseRequest } from '@/lib/supabase/serverAuth';
import { cleanText } from '@/lib/validation/orderValidation';

const ALLOWED_CATEGORIES = new Set([
  'support',
  'dispute',
  'abuse_weapons',
  'gdpr',
]);

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const rawCategory = cleanText(body.category || 'support').toLowerCase();
    const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'support';
    const subject = cleanText(body.subject);
    const message = cleanText(body.message);
    const orderId = cleanText(body.orderId);
    const senderName = cleanText(body.name) || 'Utente PrintForge';

    let userId: string | null = null;
    let senderEmail = cleanText(body.email).toLowerCase();

    try {
      const authRes = await authenticateSupabaseRequest(req, { fallbackToken: body?.accessToken });
      if (authRes.user) {
        userId = authRes.user.id;
        if (!senderEmail && authRes.user.email) {
          senderEmail = authRes.user.email.toLowerCase().trim();
        }
      }
    } catch {
      // Public inquiries allowed with explicit valid email
    }

    if (!isValidRealEmail(senderEmail)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Inserisci un indirizzo email valido per poter ricevere riscontro al ticket.',
        },
        { status: 400 }
      );
    }

    if (subject.length < 3) {
      return NextResponse.json(
        { success: false, error: 'Inserisci un oggetto di almeno 3 caratteri.' },
        { status: 400 }
      );
    }

    if (message.length < 10) {
      return NextResponse.json(
        { success: false, error: 'Descrivi il problema o la segnalazione con almeno 10 caratteri.' },
        { status: 400 }
      );
    }

    const ticketId = `SUP-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    const origin = resolveAppOrigin(req.headers.get('origin') || body.appOrigin);

    console.info('[PrintForge Support Ticket]', {
      ticketId,
      category,
      orderId: orderId || null,
      userId,
      senderEmail,
      subject,
      createdAt: new Date().toISOString(),
    });

    const categoryLabels: Record<string, string> = {
      support: 'Assistenza Utenti & Ordini',
      dispute: 'Mediazione Contestazione Escrow',
      abuse_weapons: 'Segnalazione Contenuti Vietati / Zero Weapons Policy',
      gdpr: 'Richiesta Privacy & Dati GDPR',
    };

    const receiptHtml = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#0b0c12;color:#e4e4e7;border-radius:16px;border:1px solid rgba(255,255,255,0.12);">
        <h2 style="margin:0 0 8px;color:#34d399;font-size:18px;">Ticket Registrato #${ticketId}</h2>
        <p style="margin:0 0 16px;color:#a1a1aa;font-size:13px;">PrintForge — Centro Assistenza & Segnalazioni P2P</p>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:14px;font-size:13px;line-height:1.55;">
          <div><strong>Categoria:</strong> ${categoryLabels[category] || category}</div>
          <div><strong>Oggetto:</strong> ${subject.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
          ${orderId ? `<div><strong>Riferimento Ordine:</strong> #${orderId.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>` : ''}
          <div><strong>Mittente:</strong> ${senderName.replace(/</g, '&lt;')} (${senderEmail})</div>
          <p style="margin:12px 0 0;white-space:pre-wrap;color:#d4d4d8;">${message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
        </div>
        <p style="margin:16px 0 0;font-size:12px;color:#71717a;">Portale: ${origin}</p>
      </div>
    `;

    const supportInbox = process.env.SUPPORT_INBOX_EMAIL && isValidRealEmail(process.env.SUPPORT_INBOX_EMAIL)
      ? process.env.SUPPORT_INBOX_EMAIL
      : null;

    const recipients = Array.from(new Set([senderEmail, ...(supportInbox ? [supportInbox] : [])]));
    const emailOutcome = await sendViaNodemailer({
      to: recipients,
      replyTo: senderEmail,
      subject: `[PrintForge ${ticketId}] ${subject}`,
      html: receiptHtml,
      text: `Ticket #${ticketId}\nCategoria: ${categoryLabels[category]}\nOggetto: ${subject}\n${orderId ? `Ordine: #${orderId}\n` : ''}Messaggio:\n${message}`,
      eventType: 'support_ticket',
    });

    return NextResponse.json({
      success: true,
      ticketId,
      category,
      emailDelivered: Boolean(emailOutcome.realDelivered),
      emailNote: emailOutcome.realDelivered
        ? 'Ricevuta inviata via Gmail SMTP.'
        : 'Ticket registrato in piattaforma (notifica email non inviata: verificare configurazione SMTP_USER e SMTP_PASS sul server).',
    });
  } catch (err: any) {
    console.error('[API /api/support] Error:', err?.message || err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Errore durante l\'invio della segnalazione.' },
      { status: 500 }
    );
  }
}
