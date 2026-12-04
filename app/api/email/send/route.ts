import { NextRequest, NextResponse } from 'next/server';
import {
  isValidRealEmail,
  resolveOrderParticipantsEmails,
  sendOrderLifecycleEmails,
  sendViaNodemailer,
  type OrderEmailEventType,
} from '@/lib/email/notifications';
import {
  authenticateSupabaseRequest,
  createUserScopedSupabaseClient,
  getSupabasePublicConfig,
} from '@/lib/supabase/serverAuth';

const LIFECYCLE_EVENTS = new Set<OrderEmailEventType>([
  'showcase_request_created',
  'custom_request_created',
  'maker_accepted',
  'checkout_paid',
  'chat_message',
  'qc_photos_ready',
  'qc_approved',
  'qc_rejected',
  'parcel_shipped',
  'escrow_released',
]);

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const eventType = String(body.eventType || '').trim() as OrderEmailEventType;
    const orderId = String(body.orderId || body.requestId || '').trim();
    const requestOrigin = req.headers.get('origin') || body.appOrigin || undefined;

    let optionalDb: any = undefined;
    try {
      const { hasUsableServiceKey } = getSupabasePublicConfig();
      if (!hasUsableServiceKey) {
        const authRes = await authenticateSupabaseRequest(req, { fallbackToken: body?.accessToken });
        if (authRes.accessToken) {
          optionalDb = createUserScopedSupabaseClient(authRes.accessToken);
        }
      }
    } catch {
      // Optional DB scoping fallback only
    }

    // 1. Structured Transactional Lifecycle Mode (resolves verified emails + links from Supabase)
    if (eventType && LIFECYCLE_EVENTS.has(eventType) && orderId) {
      const outcomes = await sendOrderLifecycleEmails({
        eventType,
        orderId,
        requestRow: body.requestRow || undefined,
        fallbackClientEmail: body.clientEmail || body.to || null,
        fallbackMakerEmail: body.makerEmail || body.targetCreatorEmail || null,
        fallbackClientName: body.clientName || null,
        fallbackMakerName: body.makerName || null,
        appOrigin: requestOrigin,
        messageText: body.messageText || body.messagePreview,
        senderRole: body.senderRole === 'creator' ? 'creator' : 'client',
        senderName: body.senderName,
        trackingNumber: body.trackingNumber,
        carrier: body.carrier,
        qcReason: body.qcReason || body.reason,
        amountEur: typeof body.amountEur === 'number' ? body.amountEur : undefined,
        db: optionalDb,
      });

      const deliveredList = [outcomes.clientOutcome, outcomes.makerOutcome].filter(
        (o) => o && o.realDelivered
      );
      const anyAttempted = [outcomes.clientOutcome, outcomes.makerOutcome].filter(Boolean);
      const allFailed =
        anyAttempted.length > 0 && deliveredList.length === 0;

      if (anyAttempted.length === 0) {
        console.warn('[Email API] Lifecycle event skipped: no real recipients resolved', {
          eventType,
          orderId,
        });
        return NextResponse.json(
          {
            success: false,
            realDelivered: false,
            code: 'no_recipients_resolved',
            error: 'Nessuna email destinatario valida risolta dai profili Supabase.',
          },
          { status: 400 }
        );
      }

      if (allFailed) {
        const firstErr = anyAttempted[0]!;
        console.error('[Email API] Consegna Gmail SMTP fallita:', {
          eventType,
          orderId,
          code: firstErr.code,
          error: firstErr.error,
        });
        return NextResponse.json(
          {
            success: false,
            realDelivered: false,
            code: firstErr.code || 'smtp_delivery_failed',
            error: firstErr.error || 'Invio email tramite Gmail SMTP (Nodemailer) fallito.',
            outcomes,
          },
          { status: firstErr.code === 'missing_smtp_credentials' ? 500 : 502 }
        );
      }

      return NextResponse.json({
        success: true,
        realDelivered: deliveredList.length > 0,
        id: deliveredList[0]?.id || null,
        outcomes,
      });
    }

    // 2. Direct / Legacy Email Mode (resolves fallback real email from DB orderId if needed)
    let recipient = body.to;
    if ((!recipient || !isValidRealEmail(String(recipient))) && orderId) {
      const resolved = await resolveOrderParticipantsEmails({
        orderId,
        fallbackClientEmail: body.clientEmail || null,
        fallbackMakerEmail: body.makerEmail || null,
        db: optionalDb,
      });
      if (body.recipientRole === 'creator' && resolved.makerEmail) {
        recipient = resolved.makerEmail;
      } else if (resolved.clientEmail) {
        recipient = resolved.clientEmail;
      }
    }

    if (!recipient || (Array.isArray(recipient) ? recipient.length === 0 : !isValidRealEmail(String(recipient)))) {
      return NextResponse.json(
        {
          success: false,
          realDelivered: false,
          code: 'invalid_recipient',
          error: 'Indirizzo email destinatario mancante o non valido.',
        },
        { status: 400 }
      );
    }

    const textContent = String(body.text || body.summary || '');
    const htmlContent = body.html
      ? String(body.html)
      : textContent
      ? `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;white-space:pre-wrap;line-height:1.55;">${textContent}</div>`
      : '<p>Notifica PrintForge</p>';

    const outcome = await sendViaNodemailer({
      to: recipient,
      subject: String(body.subject || 'Notifica Transazionale PrintForge'),
      html: htmlContent,
      text: textContent || String(body.subject || 'Notifica PrintForge'),
      replyTo: body.replyTo,
      eventType: body.type || 'direct_email',
      requestId: orderId || undefined,
    });

    if (!outcome.success) {
      const status =
        outcome.code === 'invalid_recipient'
          ? 400
          : outcome.code === 'missing_smtp_credentials'
          ? 500
          : 502;
      return NextResponse.json(outcome, { status });
    }

    return NextResponse.json(outcome);
  } catch (err: any) {
    console.error('[Email Send API Exception]:', err);
    return NextResponse.json(
      {
        success: false,
        realDelivered: false,
        code: 'internal_error',
        error: err?.message || 'Internal Error',
      },
      { status: 500 }
    );
  }
}
