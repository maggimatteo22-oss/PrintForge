import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { cleanEnvValue, getSupabasePublicConfig } from '@/lib/supabase/serverAuth';
import { parseBroadcastNotes, isUuid, serializeMergedBroadcastNotes } from '@/lib/stripe/escrowState';

export type OrderEmailEventType =
  | 'showcase_request_created'
  | 'custom_request_created'
  | 'maker_accepted'
  | 'checkout_paid'
  | 'chat_message'
  | 'qc_photos_ready'
  | 'qc_approved'
  | 'qc_rejected'
  | 'parcel_shipped'
  | 'escrow_released';

export interface EmailSendOutcome {
  success: boolean;
  realDelivered: boolean;
  id?: string | null;
  to: string[];
  from: string;
  eventType?: string;
  code?: string;
  error?: string;
}

const DEFAULT_APP_URL = 'https://print-forge-seven.vercel.app';
const GMAIL_SMTP_HOST = 'smtp.gmail.com';
const GMAIL_SMTP_PORT = 465;

let cachedSmtpTransporter: Transporter | null = null;
let cachedSmtpKey = '';

function getSmtpCredentials(): { smtpUser: string; smtpPass: string } {
  const smtpUser = cleanEnvValue(process.env.SMTP_USER);
  const smtpPass = cleanEnvValue(process.env.SMTP_PASS);
  return { smtpUser, smtpPass };
}

export function getDefaultFromAddress(): string {
  const { smtpUser } = getSmtpCredentials();
  return smtpUser ? `Printed <${smtpUser}>` : 'Printed';
}

function getGmailSmtpTransporter(): {
  transporter: Transporter | null;
  smtpUser: string;
  missingVars: string[];
} {
  const { smtpUser, smtpPass } = getSmtpCredentials();
  const missingVars: string[] = [];
  if (!smtpUser) missingVars.push('SMTP_USER');
  if (!smtpPass) missingVars.push('SMTP_PASS');

  if (missingVars.length > 0) {
    return { transporter: null, smtpUser, missingVars };
  }

  const cacheKey = `${smtpUser}\u0000${smtpPass}`;
  if (!cachedSmtpTransporter || cachedSmtpKey !== cacheKey) {
    cachedSmtpTransporter = nodemailer.createTransport({
      host: GMAIL_SMTP_HOST,
      port: GMAIL_SMTP_PORT,
      secure: true,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });
    cachedSmtpKey = cacheKey;
  }

  return { transporter: cachedSmtpTransporter, smtpUser, missingVars: [] };
}

export function isValidRealEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return false;
  if (
    email.endsWith('.example') ||
    email.includes('@esempio.') ||
    email.includes('@demo.') ||
    email.includes('@test.') ||
    email.includes('placeholder')
  ) {
    return false;
  }
  return true;
}

export function resolveAppOrigin(explicitOrigin?: unknown): string {
  const cleanExplicit = cleanEnvValue(explicitOrigin);
  if (cleanExplicit && /^https?:\/\//i.test(cleanExplicit)) {
    return cleanExplicit.replace(/\/+$/, '');
  }
  const cleanEnv = cleanEnvValue(process.env.NEXT_PUBLIC_APP_URL);
  if (cleanEnv && /^https?:\/\//i.test(cleanEnv)) {
    return cleanEnv.replace(/\/+$/, '');
  }
  return DEFAULT_APP_URL;
}

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtmlEmailShell(params: {
  badge: string;
  title: string;
  greeting: string;
  intro: string;
  rows: Array<{ label: string; value: string }>;
  callout?: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): string {
  const detailsHtml = params.rows
    .filter((r) => r.value)
    .map(
      (r) =>
        `<tr>
          <td style="padding:8px 12px;border-bottom:1px solid #222531;color:#9CA3AF;font-size:12px;font-family:monospace;white-space:nowrap;">${escapeHtml(r.label)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #222531;color:#F9FAFB;font-size:13px;font-weight:600;">${escapeHtml(r.value)}</td>
        </tr>`
    )
    .join('');

  return `
    <div style="background:#07070A;padding:24px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#F3F4F6;">
      <div style="max-width:580px;margin:0 auto;background:#0E1017;border:1px solid #242838;border-radius:16px;overflow:hidden;">
        <div style="padding:20px 24px;border-bottom:1px solid #1F2433;background:#0A0B10;">
          <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:#ffffff14;border:1px solid #ffffff38;color:#FFFFFF;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">
            ${escapeHtml(params.badge)}
          </div>
          <h1 style="margin:12px 0 0;font-size:19px;line-height:1.3;color:#FFFFFF;">${escapeHtml(params.title)}</h1>
        </div>
        <div style="padding:22px 24px;font-size:14px;line-height:1.6;color:#D1D5DB;">
          <p style="margin:0 0 12px;">${escapeHtml(params.greeting)}</p>
          <p style="margin:0 0 18px;">${escapeHtml(params.intro)}</p>
          ${
            detailsHtml
              ? `<table style="width:100%;border-collapse:collapse;background:#121520;border:1px solid #242838;border-radius:12px;overflow:hidden;margin-bottom:18px;">${detailsHtml}</table>`
              : ''
          }
          ${
            params.callout
              ? `<div style="padding:12px 14px;border-radius:10px;background:#ffffff0d;border:1px solid #ffffff2b;color:#E4E4E7;font-size:13px;margin-bottom:20px;">${escapeHtml(params.callout)}</div>`
              : ''
          }
          ${
            params.ctaUrl && params.ctaLabel
              ? `<div style="margin:20px 0 8px;">
                  <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#FFFFFF;color:#060608;font-weight:700;font-size:13px;text-decoration:none;letter-spacing:0.03em;">
                    ${escapeHtml(params.ctaLabel)} &rarr;
                  </a>
                </div>`
              : ''
          }
        </div>
        <div style="padding:14px 24px;border-top:1px solid #1F2433;font-size:11px;color:#6B7280;background:#0A0B10;">
          Printed P2P Manufacturing &amp; Stripe Escrow Protocol &bull; Notifica transazionale automatica
        </div>
      </div>
    </div>
  `.trim();
}

export async function sendViaNodemailer(params: {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  eventType?: string;
  requestId?: string;
  useBccForBatch?: boolean;
}): Promise<EmailSendOutcome> {
  const fromAddress = getDefaultFromAddress();
  const rawRecipients = Array.isArray(params.to) ? params.to : [params.to];
  const validRecipients = Array.from(
    new Set(
      rawRecipients
        .map((r) => String(r || '').trim().toLowerCase())
        .filter((r) => isValidRealEmail(r))
    )
  );

  if (validRecipients.length === 0) {
    console.warn('[Nodemailer SMTP] Invio saltato: nessun indirizzo destinatario reale valido', {
      eventType: params.eventType,
      requestId: params.requestId,
      rawRecipients,
    });
    return {
      success: false,
      realDelivered: false,
      to: [],
      from: fromAddress,
      eventType: params.eventType,
      code: 'invalid_recipient',
      error: 'Nessun indirizzo email destinatario valido trovato.',
    };
  }

  const { transporter, smtpUser, missingVars } = getGmailSmtpTransporter();
  if (!transporter || missingVars.length > 0) {
    const missingErrMsg = `Configurazione Gmail SMTP incompleta (${missingVars.join(', ')} mancante): imposta SMTP_USER e SMTP_PASS sul server per inviare email tramite Nodemailer.`;
    console.error(`[Nodemailer SMTP Error] ${missingErrMsg}`, {
      eventType: params.eventType,
      requestId: params.requestId,
      to: validRecipients,
      missingVars,
    });
    return {
      success: false,
      realDelivered: false,
      to: validRecipients,
      from: fromAddress,
      eventType: params.eventType,
      code: 'missing_smtp_credentials',
      error: missingErrMsg,
    };
  }

  try {
    const isBatchBcc = Boolean(params.useBccForBatch && validRecipients.length > 1);
    const mailOptions: SendMailOptions = {
      from: `Printed <${smtpUser}>`,
      to: isBatchBcc ? `Printed <${smtpUser}>` : validRecipients.join(', '),
      ...(isBatchBcc ? { bcc: validRecipients } : {}),
      subject: params.subject || 'Notifica Transazionale Printed',
      html: params.html,
      ...(params.text ? { text: params.text } : {}),
      ...(params.replyTo && isValidRealEmail(params.replyTo)
        ? { replyTo: params.replyTo }
        : {}),
    };

    const info = await transporter.sendMail(mailOptions);

    console.log('[Nodemailer SMTP Delivered]', {
      messageId: info?.messageId || null,
      eventType: params.eventType,
      requestId: params.requestId,
      from: mailOptions.from,
      to: validRecipients,
    });
    return {
      success: true,
      realDelivered: true,
      id: info?.messageId || null,
      to: validRecipients,
      from: String(mailOptions.from || fromAddress),
      eventType: params.eventType,
    };
  } catch (err: any) {
    console.error('[Nodemailer SMTP Delivery Exception]', {
      eventType: params.eventType,
      requestId: params.requestId,
      from: fromAddress,
      to: validRecipients,
      code: err?.code,
      responseCode: err?.responseCode,
      message: err?.message,
    });
    return {
      success: false,
      realDelivered: false,
      to: validRecipients,
      from: fromAddress,
      eventType: params.eventType,
      code: err?.code || 'smtp_delivery_error',
      error: err?.message || 'Errore invio email tramite Gmail SMTP (Nodemailer).',
    };
  }
}

export async function resolveSupabaseUserEmailById(
  userId?: string | null,
  dbClient?: any
): Promise<{
  email: string | null;
  fullName: string | null;
}> {
  if (!userId || !isUuid(userId)) {
    return { email: null, fullName: null };
  }
  const cleanId = String(userId).trim();
  const { hasUsableServiceKey } = getSupabasePublicConfig();
  const db = (hasUsableServiceKey ? supabaseAdmin : dbClient) || supabaseAdmin;

  try {
    const { data: prof } = await db
      .from('profiles')
      .select('email, full_name')
      .eq('id', cleanId)
      .maybeSingle();
    if (prof && isValidRealEmail(prof.email)) {
      return {
        email: String(prof.email).trim().toLowerCase(),
        fullName: prof.full_name || null,
      };
    }
  } catch {
    // profiles may be empty
  }

  try {
    const { data: ur } = await db
      .from('user_roles')
      .select('email, full_name')
      .eq('user_id', cleanId)
      .maybeSingle();
    if (ur && isValidRealEmail(ur.email)) {
      return {
        email: String(ur.email).trim().toLowerCase(),
        fullName: ur.full_name || null,
      };
    }
  } catch {
    // user_roles may be empty
  }

  if (hasUsableServiceKey) {
    try {
      const { data: authData } = await supabaseAdmin.auth.admin.getUserById(cleanId);
      const u = authData?.user;
      if (u && isValidRealEmail(u.email)) {
        return {
          email: String(u.email).trim().toLowerCase(),
          fullName:
            (u.user_metadata?.full_name as string) ||
            (u.user_metadata?.name as string) ||
            null,
        };
      }
    } catch {
      // auth.admin fallback optional
    }
  }

  return { email: null, fullName: null };
}

export async function resolveCreatorPoolEmails(params: {
  excludeUserId?: string | null;
  excludeEmail?: string | null;
  limit?: number;
  db?: any;
}): Promise<string[]> {
  const emails = new Set<string>();
  const exId = String(params.excludeUserId || '').trim().toLowerCase();
  const exMail = String(params.excludeEmail || '').trim().toLowerCase();
  const max = params.limit || 25;
  const { hasUsableServiceKey } = getSupabasePublicConfig();
  const db = (hasUsableServiceKey ? supabaseAdmin : params.db) || supabaseAdmin;

  const tryAdd = (email?: string | null, uid?: string | null) => {
    if (emails.size >= max) return;
    if (uid && exId && String(uid).trim().toLowerCase() === exId) return;
    if (!isValidRealEmail(email)) return;
    const clean = String(email).trim().toLowerCase();
    if (exMail && clean === exMail) return;
    emails.add(clean);
  };

  try {
    const { data: roleRows } = await db
      .from('user_roles')
      .select('user_id, email, role')
      .in('role', ['creator', 'maker'])
      .limit(50);
    (roleRows || []).forEach((r: any) => tryAdd(r.email, r.user_id));
  } catch {}

  try {
    const { data: profRows } = await db
      .from('profiles')
      .select('id, email, role')
      .in('role', ['creator', 'maker'])
      .limit(50);
    (profRows || []).forEach((p: any) => tryAdd(p.email, p.id));
  } catch {}

  try {
    const { data: workRows } = await db
      .from('broadcast_requests')
      .select('client_email, client_id, maker_id')
      .eq('status', 'PORTFOLIO_WORK')
      .limit(50);
    (workRows || []).forEach((w: any) =>
      tryAdd(w.client_email, w.maker_id || w.client_id)
    );
  } catch {}

  return Array.from(emails);
}

export async function resolveOrderParticipantsEmails(params: {
  orderId?: string | null;
  requestRow?: any;
  fallbackClientEmail?: string | null;
  fallbackMakerEmail?: string | null;
  fallbackClientName?: string | null;
  fallbackMakerName?: string | null;
  db?: any;
}) {
  const { hasUsableServiceKey } = getSupabasePublicConfig();
  const db = (hasUsableServiceKey ? supabaseAdmin : params.db) || supabaseAdmin;
  const providedRow = params.requestRow || null;
  let dbRow: any = null;

  if (params.orderId) {
    try {
      const { data } = await db
        .from('broadcast_requests')
        .select('*')
        .eq('id', params.orderId)
        .maybeSingle();
      dbRow = data || null;
    } catch {}
  }

  const row = dbRow
    ? { ...(providedRow || {}), ...dbRow }
    : providedRow || null;

  const parsedDb = parseBroadcastNotes(dbRow?.notes);
  const parsedProvided = parseBroadcastNotes(providedRow?.notes);
  const meta = {
    ...(parsedProvided.meta || {}),
    ...(parsedDb.meta || {}),
  };

  let clientEmail =
    (isValidRealEmail(row?.client_email) ? String(row.client_email).trim().toLowerCase() : null) ||
    (isValidRealEmail(row?.clientEmail) ? String(row.clientEmail).trim().toLowerCase() : null) ||
    (isValidRealEmail(meta.clientEmail) ? String(meta.clientEmail).trim().toLowerCase() : null) ||
    (isValidRealEmail(params.fallbackClientEmail)
      ? String(params.fallbackClientEmail).trim().toLowerCase()
      : null);

  let clientName =
    row?.client_name ||
    row?.clientName ||
    meta.shippingName ||
    params.fallbackClientName ||
    'Cliente Printed';

  const clientUid =
    row?.client_id ||
    (isUuid(row?.userId) ? row.userId : null) ||
    (isUuid(meta.client_id) ? meta.client_id : null) ||
    (isUuid(meta.userId) ? meta.userId : null);
  if (!clientEmail && clientUid) {
    const resolved = await resolveSupabaseUserEmailById(clientUid, db);
    if (resolved.email) clientEmail = resolved.email;
    if (!row?.client_name && !row?.clientName && resolved.fullName) clientName = resolved.fullName;
  }

  let makerEmail =
    (isValidRealEmail(meta.makerEmail) ? String(meta.makerEmail).trim().toLowerCase() : null) ||
    (isValidRealEmail(row?.makerEmail) ? String(row.makerEmail).trim().toLowerCase() : null) ||
    (isValidRealEmail(meta.targetCreatorEmail)
      ? String(meta.targetCreatorEmail).trim().toLowerCase()
      : null) ||
    (isValidRealEmail(row?.targetCreatorEmail)
      ? String(row.targetCreatorEmail).trim().toLowerCase()
      : null) ||
    (isValidRealEmail(params.fallbackMakerEmail)
      ? String(params.fallbackMakerEmail).trim().toLowerCase()
      : null);

  let makerName =
    row?.maker_name ||
    row?.acceptedBy ||
    row?.maker ||
    meta.makerName ||
    meta.targetCreatorName ||
    row?.targetCreatorName ||
    params.fallbackMakerName ||
    'Creator Printed';

  const makerUid =
    row?.maker_id ||
    (isUuid(meta.maker_id) ? meta.maker_id : null) ||
    (isUuid(meta.makerUserId) ? meta.makerUserId : null) ||
    (isUuid(row?.makerUserId) ? row.makerUserId : null) ||
    (isUuid(meta.targetCreatorId) ? meta.targetCreatorId : null) ||
    (isUuid(row?.targetCreatorId) ? row.targetCreatorId : null);

  if (!makerEmail && makerUid) {
    const resolved = await resolveSupabaseUserEmailById(makerUid, db);
    if (resolved.email) makerEmail = resolved.email;
    if (!row?.maker_name && !row?.maker && resolved.fullName) makerName = resolved.fullName;
  }

  return {
    row,
    meta,
    clientUid,
    clientEmail,
    clientName,
    makerUid,
    makerEmail,
    makerName,
  };
}

export async function sendOrderLifecycleEmails(params: {
  eventType: OrderEmailEventType;
  orderId: string;
  requestRow?: any;
  fallbackClientEmail?: string | null;
  fallbackMakerEmail?: string | null;
  fallbackClientName?: string | null;
  fallbackMakerName?: string | null;
  appOrigin?: string;
  messageText?: string;
  senderRole?: 'client' | 'creator';
  senderName?: string;
  trackingNumber?: string;
  carrier?: string;
  qcReason?: string;
  amountEur?: number;
  db?: any;
}): Promise<{
  clientOutcome?: EmailSendOutcome;
  makerOutcome?: EmailSendOutcome;
}> {
  const origin = resolveAppOrigin(params.appOrigin);
  const p = await resolveOrderParticipantsEmails({
    orderId: params.orderId,
    requestRow: params.requestRow,
    fallbackClientEmail: params.fallbackClientEmail,
    fallbackMakerEmail: params.fallbackMakerEmail,
    fallbackClientName: params.fallbackClientName,
    fallbackMakerName: params.fallbackMakerName,
    db: params.db,
  });

  const row = p.row || {};
  const meta = p.meta || {};
  const title = row.title || params.requestRow?.title || 'Componente 3D';
  const material = row.material || params.requestRow?.material || 'PETG Tecnico';
  const dimensions = row.dimensions || params.requestRow?.dimensions || '';
  const budget =
    row.budget ||
    (typeof params.amountEur === 'number' && params.amountEur > 0
      ? `€ ${params.amountEur.toFixed(2).replace('.', ',')}`
      : params.requestRow?.budget || 'Da concordare');

  const commonRows = [
    { label: 'ID Commessa', value: `#${params.orderId}` },
    { label: 'Componente / Opera', value: title },
    { label: 'Materiale', value: material },
    { label: 'Dimensioni', value: dimensions },
    { label: 'Importo', value: budget },
  ];

  let clientOutcome: EmailSendOutcome | undefined;
  let makerOutcome: EmailSendOutcome | undefined;

  switch (params.eventType) {
    case 'showcase_request_created':
    case 'custom_request_created': {
      const isShowcase = params.eventType === 'showcase_request_created';
      if (p.clientEmail) {
        const subject = isShowcase
          ? `Richiesta Diretta Inviata a ${p.makerName} (#${params.orderId}) — Printed`
          : `Conferma Pubblicazione Richiesta #${params.orderId} — Printed`;
        const html = buildHtmlEmailShell({
          badge: isShowcase ? 'ORDINE VETRINA 2D' : 'NUOVA RICHIESTA LIVE',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: isShowcase
            ? `La tua richiesta per l'opera "${title}" è stata salvata ed inviata al Creator ${p.makerName}. Puoi monitorarla subito nella tua area Live Request.`
            : `La tua richiesta di stampa 3D "${title}" è stata pubblicata con successo nella bacheca Printed ed è ora visibile ai Maker certificati.`,
          rows: [
            ...commonRows,
            ...(isShowcase ? [{ label: 'Creator Destinatario', value: p.makerName }] : []),
          ],
          callout:
            'Nessun addebito effettuato: Chat 1-a-1 e Checkout Stripe Escrow si attiveranno appena il Maker prenderà in carico la richiesta.',
          ctaLabel: 'Apri le tue Live Request',
          ctaUrl: `${origin}/live-requests`,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\nID: #${params.orderId}\nOpera: ${title}\nImporto: ${budget}\nApri Live Request: ${origin}/live-requests`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }

      if (isShowcase && p.makerEmail) {
        const subject = `Nuova Richiesta dalla Vetrina 2D: #${params.orderId} da ${p.clientName}`;
        const html = buildHtmlEmailShell({
          badge: 'CONTATTO DIRETTO VETRINA 2D',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: `Il cliente ${p.clientName} ha cliccato "Contatta il Maker" sulla tua opera in Vetrina 2D (#${params.orderId}).`,
          rows: [...commonRows, { label: 'Cliente', value: p.clientName }],
          callout:
            'Apri la tua Bacheca Richieste per prendere in carico la commessa e sbloccare la Chat 1-a-1 con il cliente.',
          ctaLabel: 'Apri Bacheca Richieste',
          ctaUrl: `${origin}/richieste`,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\nCliente: ${p.clientName}\nOpera: ${title}\nApri Bacheca: ${origin}/richieste`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      } else if (!isShowcase) {
        const poolEmails = await resolveCreatorPoolEmails({
          excludeUserId: p.clientUid,
          excludeEmail: p.clientEmail,
          limit: 20,
          db: params.db,
        });
        if (poolEmails.length > 0) {
          const subject = `Nuova Commessa Disponibile in Bacheca #${params.orderId} — ${title}`;
          const html = buildHtmlEmailShell({
            badge: 'NUOVA COMMESSA IN BACHECA',
            title,
            greeting: 'Ciao Maker,',
            intro: `Un cliente ha appena pubblicato una nuova richiesta di manifattura 3D (#${params.orderId}).`,
            rows: [...commonRows, { label: 'Città Consegna', value: meta.shippingCity || row.client_city || '' }],
            callout:
              'Accedi alla Bacheca Richieste dei Clienti per esaminare le specifiche ed eventualmente prenderla in carico.',
            ctaLabel: 'Vai alla Bacheca Richieste',
            ctaUrl: `${origin}/richieste`,
          });
          makerOutcome = await sendViaNodemailer({
            to: poolEmails,
            subject,
            html,
            text: `${subject}\n\nMateriale: ${material}\nBudget: ${budget}\nBacheca: ${origin}/richieste`,
            eventType: params.eventType,
            requestId: params.orderId,
            useBccForBatch: true,
          });
        }
      }
      break;
    }

    case 'maker_accepted': {
      if (p.clientEmail) {
        const subject = `Richiesta #${params.orderId} Presa in Carico da ${p.makerName} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'PRESA IN CARICO CONFERMATA',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: `L'officina ${p.makerName} ha preso in carico la tua commessa #${params.orderId}. La Chat privata 1-a-1 e il Checkout Escrow sono ora sbloccati.`,
          rows: [...commonRows, { label: 'Maker Assegnato', value: p.makerName }],
          callout: 'Concorda gli ultimi dettagli in Chat e blocca i fondi in garanzia nella Stanza Escrow.',
          ctaLabel: 'Apri Live Request & Chat 1-1',
          ctaUrl: `${origin}/live-requests`,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\nMaker: ${p.makerName}\nLive Request: ${origin}/live-requests`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      if (p.makerEmail) {
        const subject = `Conferma Presa in Carico Commessa #${params.orderId} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'INCARICO ATTIVO',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: `Hai preso in carico la commessa #${params.orderId} di ${p.clientName}. Usa la Chat 1-a-1 e la sezione Attività per il collaudo a 3 foto.`,
          rows: [...commonRows, { label: 'Cliente', value: p.clientName }],
          ctaLabel: 'Apri Attività & Collaudo',
          ctaUrl: `${origin}/activity`,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\nCliente: ${p.clientName}\nAttività: ${origin}/activity`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }

    case 'checkout_paid': {
      if (p.clientEmail) {
        const subject = `Pagamento Escrow Confermato #${params.orderId} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'FONDI PROTETTI IN STRIPE ESCROW',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: `Il tuo pagamento per la commessa #${params.orderId} è stato autorizzato e custodito in garanzia Stripe Escrow fino al collaudo 3 foto e consegna.`,
          rows: [...commonRows, { label: 'Maker Incaricato', value: p.makerName }],
          ctaLabel: 'Apri Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\nEscrow Room: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      if (p.makerEmail) {
        const subject = `Fondi Escrow Bloccati per Commessa #${params.orderId} — Inizia Stampa!`;
        const html = buildHtmlEmailShell({
          badge: 'CHECKOUT COMPLETATO · PRODUZIONE AUTORIZZATA',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: `Il cliente ${p.clientName} ha completato il pagamento su Stripe Escrow per #${params.orderId}. Puoi avviare la stampa e caricare poi le 3 foto di collaudo.`,
          rows: [...commonRows, { label: 'Cliente', value: p.clientName }],
          ctaLabel: 'Apri Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\nEscrow Room: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }

    case 'chat_message': {
      const fromCreator = params.senderRole === 'creator';
      const destEmail = fromCreator ? p.clientEmail : p.makerEmail;
      const destName = fromCreator ? p.clientName : p.makerName;
      const senderLabel = params.senderName || (fromCreator ? p.makerName : p.clientName);
      const destUrl = fromCreator ? `${origin}/live-requests` : `${origin}/chat`;
      if (destEmail) {
        const subject = `Nuovo messaggio su #${params.orderId} da ${senderLabel} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'NUOVO MESSAGGIO IN CHAT 1-A-1',
          title,
          greeting: `Ciao ${destName},`,
          intro: `${senderLabel} ti ha scritto nella chat privata della commessa #${params.orderId}:`,
          rows: [
            { label: 'Commessa', value: `#${params.orderId} — ${title}` },
            { label: 'Messaggio', value: String(params.messageText || '📷 Allegato inviato in chat').slice(0, 280) },
          ],
          ctaLabel: 'Rispondi in Chat 1-1',
          ctaUrl: destUrl,
        });
        const out = await sendViaNodemailer({
          to: destEmail,
          subject,
          html,
          text: `${subject}\n\n"${String(params.messageText || '').slice(0, 280)}"\n\nApri chat: ${destUrl}`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
        if (fromCreator) clientOutcome = out;
        else makerOutcome = out;
      }
      break;
    }

    case 'qc_photos_ready': {
      if (p.clientEmail) {
        const escrowDirectUrl = `${origin}/escrow/${encodeURIComponent(params.orderId)}`;
        const subject = `Sono arrivate le tue 3 foto di collaudo — printed. (#${params.orderId})`;
        const html = buildHtmlEmailShell({
          badge: '3 FOTO DI COLLAUDO PRONTE',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: `${p.makerName} ha completato il pezzo "${title}" e ha caricato tutte e 3 le foto di collaudo nella tua Escrow Room. Puoi ora verificarle e procedere con l'approvazione.`,
          rows: commonRows,
          ctaLabel: 'Apri Escrow Room e Verifica le 3 Foto',
          ctaUrl: escrowDirectUrl,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\n${p.makerName} ha caricato le 3 foto di collaudo per "${title}".\nApri la tua Escrow Room: ${escrowDirectUrl}`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }

    case 'qc_approved':
    case 'qc_rejected': {
      const approved = params.eventType === 'qc_approved';
      if (p.makerEmail) {
        const escrowDirectUrl = `${origin}/escrow/${encodeURIComponent(params.orderId)}`;
        const subject = approved
          ? `Esito collaudo: il cliente ha accettato (#${params.orderId}) — printed.`
          : `Esito collaudo: il cliente ha rifiutato (#${params.orderId}) — printed.`;
        const html = buildHtmlEmailShell({
          badge: approved ? 'ESITO COLLAUDO: ACCETTATO' : 'ESITO COLLAUDO: RIFIUTATO',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: approved
            ? `Il cliente ${p.clientName} ha accettato le 3 foto di collaudo per #${params.orderId}. La spedizione Packlink PRO e il tracking sono ora sbloccati: puoi generare l'etichetta PDF e spedire il pacco.`
            : `Il cliente ${p.clientName} ha rifiutato le 3 foto di collaudo per #${params.orderId}: "${params.qcReason || 'Verifica i dettagli nella Chat 1-1 e carica 3 nuove foto QC.'}". La spedizione resta bloccata fino a nuova approvazione.`,
          rows: commonRows,
          ctaLabel: approved ? 'Apri Escrow & Spedisci Pacco' : 'Apri Escrow / Carica Nuove Foto',
          ctaUrl: escrowDirectUrl,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\n${escrowDirectUrl}`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }

    case 'parcel_shipped': {
      const rawTrack = params.trackingNumber || row.tracking_number || meta.trackingNumber || '';
      const tracking =
        rawTrack && !/^PF-/i.test(String(rawTrack).trim())
          ? String(rawTrack).trim()
          : 'In aggiornamento';
      const carrier = params.carrier || row.shipping_carrier || meta.shippingCarrier || 'Corriere Packlink PRO';
      if (p.clientEmail) {
        const subject = `Pacco Spedito! Tracking: ${tracking} (${carrier}) #${params.orderId}`;
        const html = buildHtmlEmailShell({
          badge: 'SPEDIZIONE AFFIDATA AL CORRIERE',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: `L'officina ${p.makerName} ha affidato il tuo ordine #${params.orderId} al corriere espresso ${carrier}.`,
          rows: [
            ...commonRows,
            { label: 'Corriere', value: carrier },
            { label: 'Codice Tracking', value: tracking },
          ],
          ctaLabel: 'Segui Spedizione in Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\nTracking: ${tracking}\nEscrow: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      if (p.makerEmail) {
        const subject = `Conferma Spedizione Registrata #${params.orderId} (${tracking})`;
        const html = buildHtmlEmailShell({
          badge: 'SPEDIZIONE REGISTRATA',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: `La spedizione della commessa #${params.orderId} verso ${p.clientName} è stata registrata correttamente.`,
          rows: [
            ...commonRows,
            { label: 'Corriere', value: carrier },
            { label: 'Codice Tracking', value: tracking },
          ],
          ctaLabel: 'Visualizza Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\nEscrow: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }

    case 'escrow_released': {
      if (p.clientEmail) {
        const subject = `Ordine Completato & Fondi Escrow Svincolati #${params.orderId} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'ORDINE COMPLETATO · ESCROW RILASCIATO',
          title,
          greeting: `Gentile ${p.clientName},`,
          intro: `La consegna dell'ordine #${params.orderId} è stata confermata allo Step 4 e il corrispettivo Escrow è stato trasferito al Maker verificato ${p.makerName}.`,
          rows: [...commonRows, { label: 'Maker', value: p.makerName }],
          ctaLabel: 'Apri Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        clientOutcome = await sendViaNodemailer({
          to: p.clientEmail,
          subject,
          html,
          text: `${subject}\n\nEscrow Room: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      if (p.makerEmail) {
        const subject = `Bonifico Stripe Connect Avviato per Commessa #${params.orderId} — Printed`;
        const html = buildHtmlEmailShell({
          badge: 'PAYOUT STRIPE CONNECT RILASCIATO',
          title,
          greeting: `Ciao ${p.makerName},`,
          intro: `La consegna della commessa #${params.orderId} è stata confermata: lo svincolo dei fondi Escrow verso il tuo account Stripe Connect è stato avviato.`,
          rows: [...commonRows, { label: 'Cliente', value: p.clientName }],
          ctaLabel: 'Apri Escrow Room',
          ctaUrl: `${origin}/escrow`,
        });
        makerOutcome = await sendViaNodemailer({
          to: p.makerEmail,
          subject,
          html,
          text: `${subject}\n\nEscrow Room: ${origin}/escrow`,
          eventType: params.eventType,
          requestId: params.orderId,
        });
      }
      break;
    }
  }

  return { clientOutcome, makerOutcome };
}

export async function triggerIdempotentEscrowPaidEmails(params: {
  orderId: string;
  updatedRow: any;
  fallbackClientEmail?: string | null;
  fallbackMakerEmail?: string | null;
  appOrigin?: string;
}): Promise<void> {
  if (!params.orderId || !params.updatedRow) return;
  const parsed = parseBroadcastNotes(params.updatedRow.notes);
  if (parsed.meta?.escrowPaidEmailSent === true) {
    return;
  }
  try {
    const outcomes = await sendOrderLifecycleEmails({
      eventType: 'checkout_paid',
      orderId: params.orderId,
      requestRow: params.updatedRow,
      fallbackClientEmail: params.fallbackClientEmail,
      fallbackMakerEmail: params.fallbackMakerEmail,
      appOrigin: params.appOrigin,
    });
    if (outcomes.clientOutcome?.realDelivered || outcomes.makerOutcome?.realDelivered) {
      const flaggedNotes = serializeMergedBroadcastNotes(params.updatedRow.notes, {
        escrowPaidEmailSent: true,
        escrowPaidEmailSentAt: new Date().toISOString(),
      });
      await supabaseAdmin
        .from('broadcast_requests')
        .update({ notes: flaggedNotes })
        .eq('id', params.orderId);
    }
  } catch (err) {
    console.error('[Escrow Paid Email Error]', { orderId: params.orderId, err });
  }
}
