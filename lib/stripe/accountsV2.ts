import type Stripe from 'stripe';
import type { CreatorStripeConnectSummary } from '@/lib/stripe/escrowState';
import { summarizeStripeConnectAccount } from '@/lib/stripe/escrowState';

const STRIPE_API_BASE = 'https://api.stripe.com';
const DEFAULT_V2_VERSION = process.env.STRIPE_ACCOUNTS_V2_VERSION || '2026-11-18.preview';
const FALLBACK_V2_VERSIONS = ['2026-11-18.preview', '2026-11-18.endive', '2025-09-30.clover'];

export interface StripeV2RequestError extends Error {
  statusCode?: number;
  code?: string;
  param?: string;
  rawType?: string;
}

function getStripeSecretKey(): string {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!key) {
    throw new Error('Chiave STRIPE_SECRET_KEY non configurata sul server.');
  }
  return key;
}

async function performStripeV2Http(
  path: string,
  method: 'GET' | 'POST',
  body: Record<string, any> | undefined,
  stripeVersion: string | null
): Promise<any> {
  const secretKey = getStripeSecretKey();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey}`,
    'Content-Type': 'application/json',
  };
  if (stripeVersion) {
    headers['Stripe-Version'] = stripeVersion;
  }

  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errObj = payload?.error || {};
    const err = new Error(
      errObj.message || `Stripe v2 HTTP ${res.status} su ${path}`
    ) as StripeV2RequestError;
    err.statusCode = res.status;
    err.code = errObj.code;
    err.param = errObj.param;
    err.rawType = errObj.type;
    throw err;
  }
  return payload;
}

async function stripeV2Request(
  path: string,
  method: 'GET' | 'POST',
  body?: Record<string, any>
): Promise<any> {
  const versionsToTry: Array<string | null> = Array.from(
    new Set([DEFAULT_V2_VERSION, ...FALLBACK_V2_VERSIONS, null])
  );

  let lastError: StripeV2RequestError | null = null;
  for (const ver of versionsToTry) {
    try {
      return await performStripeV2Http(path, method, body, ver);
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      const isVersionError =
        err?.statusCode === 400 &&
        (err?.param === 'Stripe-Version' ||
          msg.includes('stripe-version') ||
          msg.includes('invalid api version') ||
          msg.includes('unknown version'));
      if (!isVersionError) {
        throw err;
      }
    }
  }
  throw lastError || new Error(`Richiesta Stripe Accounts v2 fallita su ${path}`);
}

export async function createConnectedAccountV2(params: {
  stripe: Stripe;
  email: string;
  displayName: string;
  firstName: string;
  lastName: string;
  businessType: 'individual' | 'business';
  ibanCountry?: string;
  metadata?: Record<string, string>;
}): Promise<{ accountId: string; v2Account: any; v1Account: Stripe.Account | null }> {
  const countryLower = 'it';
  const isBusiness = params.businessType === 'business';

  const identity: Record<string, any> = {
    country: countryLower,
    entity_type: isBusiness ? 'company' : 'individual',
    ...(isBusiness
      ? {
          business_details: {
            name: params.displayName,
          },
        }
      : {
          individual: {
            given_name: params.firstName,
            surname: params.lastName,
          },
        }),
  };

  // Strict Accounts v2 payload: NO legacy `type` field, explicit `losses_collector: 'stripe'`
  const baseV2Payload: Record<string, any> = {
    contact_email: params.email,
    display_name: params.displayName,
    dashboard: 'express',
    identity,
    defaults: {
      responsibilities: {
        fees_collector: 'stripe',
        losses_collector: 'stripe',
      },
    },
    configuration: {
      recipient: {
        capabilities: {
          stripe_balance: {
            stripe_transfers: { requested: true },
          },
        },
      },
      merchant: {
        capabilities: {
          card_payments: { requested: true },
        },
      },
    },
    include: [
      'configuration.merchant',
      'configuration.recipient',
      'identity',
      'requirements',
    ],
  };

  if (params.metadata && Object.keys(params.metadata).length > 0) {
    baseV2Payload.metadata = params.metadata;
  }

  let v2Account: any = null;
  let shouldFallbackToV1 = false;
  try {
    v2Account = await stripeV2Request('/v2/core/accounts', 'POST', baseV2Payload);
  } catch (err: any) {
    const errMsg = String(err?.message || '').toLowerCase();
    const errCode = String(err?.code || '').toLowerCase();
    const isMetadataError =
      err?.statusCode === 400 && (err?.param === 'metadata' || errMsg.includes('metadata'));

    if (isMetadataError) {
      const { metadata: _omitted, ...withoutMetadata } = baseV2Payload;
      try {
        v2Account = await stripeV2Request('/v2/core/accounts', 'POST', withoutMetadata);
      } catch (retryErr: any) {
        const rCode = String(retryErr?.code || '').toLowerCase();
        const rMsg = String(retryErr?.message || '').toLowerCase();
        if (
          rCode === 'accounts_v2_access_blocked' ||
          retryErr?.statusCode === 403 ||
          retryErr?.statusCode === 404 ||
          (retryErr?.statusCode === 400 &&
            (rMsg.includes('v2') || rMsg.includes('stripe-version') || rMsg.includes('unrecognized')))
        ) {
          shouldFallbackToV1 = true;
        } else {
          throw retryErr;
        }
      }
    } else if (
      errCode === 'accounts_v2_access_blocked' ||
      err?.statusCode === 403 ||
      err?.statusCode === 404 ||
      (err?.statusCode === 400 &&
        (errMsg.includes('v2') ||
          errMsg.includes('stripe-version') ||
          errMsg.includes('unrecognized') ||
          errCode === 'url_invalid'))
    ) {
      shouldFallbackToV1 = true;
    } else {
      throw err;
    }
  }

  if (shouldFallbackToV1) {
    const v1ControllerAccount = await params.stripe.accounts.create({
      country: 'IT',
      email: params.email,
      controller: {
        fees: { payer: 'application' },
        losses: { payments: 'stripe' },
        requirement_collection: 'stripe',
        stripe_dashboard: { type: 'express' },
      },
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      business_type: isBusiness ? 'company' : 'individual',
      ...(isBusiness
        ? {
            company: { name: params.displayName },
            business_profile: { name: params.displayName },
          }
        : {
            individual: {
              first_name: params.firstName,
              last_name: params.lastName,
              email: params.email,
            },
            business_profile: { name: params.displayName },
          }),
      metadata: params.metadata,
    });

    return {
      accountId: v1ControllerAccount.id,
      v2Account: null,
      v1Account: v1ControllerAccount,
    };
  }

  const accountId = String(v2Account?.id || '').trim();
  if (!accountId) {
    throw new Error('Stripe Accounts v2 non ha restituito un ID account valido.');
  }

  let v1Account: Stripe.Account | null = null;
  try {
    v1Account = await params.stripe.accounts.retrieve(accountId, {
      expand: ['external_accounts'],
    });
  } catch {
    v1Account = null;
  }

  return { accountId, v2Account, v1Account };
}

function summarizeFromV2Payload(accountId: string, v2Account: any): Partial<CreatorStripeConnectSummary> {
  if (!v2Account || typeof v2Account !== 'object') return {};

  const recipientTransfersStatus =
    v2Account?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
  const recipientPayoutsStatus =
    v2Account?.configuration?.recipient?.capabilities?.stripe_balance?.payouts?.status;
  const merchantCardStatus =
    v2Account?.configuration?.merchant?.capabilities?.card_payments?.status;

  const transfersActiveV2 = recipientTransfersStatus === 'active';
  const payoutsActiveV2 =
    recipientPayoutsStatus === 'active' || transfersActiveV2;

  const reqEntries = Array.isArray(v2Account?.requirements?.entries)
    ? v2Account.requirements.entries
    : [];
  const currentlyDueV2 = reqEntries
    .filter((entry: any) => entry?.minimum_deadline?.status === 'currently_due' || entry?.deadline)
    .map((entry: any) => String(entry?.description || entry?.requested_capabilities?.join(',') || 'verification_required'))
    .filter(Boolean);

  return {
    stripeAccountId: accountId,
    payoutsEnabled: payoutsActiveV2,
    chargesEnabled: merchantCardStatus === 'active',
    transfersActive: transfersActiveV2,
    requirementsDue: currentlyDueV2.length > 0 ? currentlyDueV2 : undefined,
  };
}

export async function retrieveConnectedAccountUnified(
  accountId: string,
  stripe: Stripe
): Promise<{
  accountId: string;
  v1Account: Stripe.Account | null;
  v2Account: any | null;
  summary: CreatorStripeConnectSummary;
}> {
  let v1Account: Stripe.Account | null = null;
  let v2Account: any | null = null;
  let v1Error: any = null;

  try {
    v1Account = await stripe.accounts.retrieve(accountId, {
      expand: ['external_accounts'],
    });
  } catch (err) {
    v1Error = err;
  }

  try {
    const query =
      'include[0]=configuration.recipient&include[1]=configuration.merchant&include[2]=requirements&include[3]=identity';
    v2Account = await stripeV2Request(`/v2/core/accounts/${encodeURIComponent(accountId)}?${query}`, 'GET');
  } catch {
    v2Account = null;
  }

  if (!v1Account && !v2Account) {
    throw v1Error || new Error(`Account Stripe Connect ${accountId} non trovato.`);
  }

  const baseSummary: CreatorStripeConnectSummary = v1Account
    ? summarizeStripeConnectAccount(v1Account)
    : {
        stripeAccountId: accountId,
        payoutVerified: false,
        payoutsEnabled: false,
        chargesEnabled: false,
        detailsSubmitted: false,
        transfersActive: false,
        requirementsDue: [],
        disabledReason: null,
        externalAccountLast4: null,
        bankName: null,
      };

  const v2Partial = summarizeFromV2Payload(accountId, v2Account);
  const payoutsEnabled = Boolean(baseSummary.payoutsEnabled || v2Partial.payoutsEnabled);
  const chargesEnabled = Boolean(baseSummary.chargesEnabled || v2Partial.chargesEnabled);
  const transfersActive = Boolean(
    baseSummary.transfersActive || (v2Partial.transfersActive && payoutsEnabled)
  );
  const requirementsDue =
    baseSummary.requirementsDue.length > 0
      ? baseSummary.requirementsDue
      : v2Partial.requirementsDue || [];
  const detailsSubmitted = Boolean(
    baseSummary.detailsSubmitted || (payoutsEnabled && requirementsDue.length === 0)
  );
  const payoutVerified = Boolean(payoutsEnabled && detailsSubmitted);

  return {
    accountId: v1Account?.id || String(v2Account?.id || accountId),
    v1Account,
    v2Account,
    summary: {
      ...baseSummary,
      payoutVerified,
      payoutsEnabled,
      chargesEnabled,
      detailsSubmitted,
      transfersActive: Boolean(payoutVerified && (transfersActive || chargesEnabled)),
      requirementsDue,
    },
  };
}

export async function createConnectedAccountLinkUnified(params: {
  stripe: Stripe;
  accountId: string;
  action: 'onboarding_link' | 'dashboard_link';
  origin: string;
  v2Account?: any | null;
}): Promise<{ url: string; linkType: 'account_onboarding' | 'express_dashboard' }> {
  const refreshUrl = `${params.origin}/?stripe_connect_refresh=1&account_id=${encodeURIComponent(
    params.accountId
  )}`;
  const returnUrl = `${params.origin}/?stripe_connect_return=1&account_id=${encodeURIComponent(
    params.accountId
  )}`;

  if (params.action === 'dashboard_link') {
    try {
      const v2DashLink = await stripeV2Request('/v2/core/account_links', 'POST', {
        account: params.accountId,
        use_case: {
          type: 'account_dashboard',
          account_dashboard: {
            refresh_url: refreshUrl,
          },
        },
      });
      if (v2DashLink?.url) {
        return { url: v2DashLink.url, linkType: 'express_dashboard' };
      }
    } catch {
      // Try v1 login link below
    }

    try {
      const loginLink = await params.stripe.accounts.createLoginLink(params.accountId);
      if (loginLink?.url) {
        return { url: loginLink.url, linkType: 'express_dashboard' };
      }
    } catch {
      // Fallback to onboarding link below
    }
  }

  // Detect configured personas on v2 account to avoid `configs_must_match_to_use_account_links`
  const configuredList: string[] = [];
  if (params.v2Account?.configuration?.recipient) configuredList.push('recipient');
  if (params.v2Account?.configuration?.merchant) configuredList.push('merchant');

  const configCandidates: string[][] =
    configuredList.length > 0
      ? [configuredList, ['recipient']]
      : [
          ['recipient', 'merchant'],
          ['recipient'],
        ];

  for (const configurations of configCandidates) {
    try {
      const v2Link = await stripeV2Request('/v2/core/account_links', 'POST', {
        account: params.accountId,
        use_case: {
          type: 'account_onboarding',
          account_onboarding: {
            configurations,
            refresh_url: refreshUrl,
            return_url: returnUrl,
          },
        },
      });
      if (v2Link?.url) {
        return { url: v2Link.url, linkType: 'account_onboarding' };
      }
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      if (code === 'configs_must_match_to_use_account_links') {
        continue;
      }
      // For other errors (or older accounts), fall through to v1 accountLinks compatibility endpoint
      break;
    }
  }

  const v1AccountLink = await params.stripe.accountLinks.create({
    account: params.accountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  });
  if (!v1AccountLink?.url || !/^https?:\/\//i.test(v1AccountLink.url)) {
    throw new Error('Stripe Connect non ha generato un URL di onboarding valido.');
  }
  return {
    url: v1AccountLink.url,
    linkType: 'account_onboarding',
  };
}

export function formatFriendlyStripeConnectError(error: any): {
  status: number;
  message: string;
  code: string;
} {
  const raw = String(error?.message || '').trim();
  const rawLower = raw.toLowerCase();
  const code = String(error?.code || 'stripe_connect_error');
  const status =
    typeof error?.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
      ? 400
      : 502;

  if (rawLower.includes('losses_collector') || rawLower.includes('accounts v1')) {
    return {
      status: 400,
      code,
      message:
        'Configurazione account Stripe Connect incompatibile con Accounts v1: verifica le impostazioni Connect (Accounts v2 / losses_collector = stripe) o riprova tra poco. I tuoi dati inseriti sono stati conservati.',
    };
  }
  if (rawLower.includes('invalid api key') || code === 'api_key_expired') {
    return {
      status: 503,
      code: 'stripe_config_error',
      message:
        'Chiave API Stripe non valida o scaduta sul server. Contatta il supporto o verifica la configurazione ambiente Stripe.',
    };
  }
  return {
    status,
    code,
    message: raw
      ? `Errore Stripe Connect: ${raw}`
      : 'Impossibile completare la verifica bancaria su Stripe Connect. I dati inseriti sono stati conservati.',
  };
}
