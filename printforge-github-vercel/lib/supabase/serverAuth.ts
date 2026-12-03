import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';

export const FALLBACK_SUPABASE_URL = 'https://oxvfrbpmelcpryksfcpz.supabase.co';
const FALLBACK_SUPABASE_ANON_KEY = 'sb_publishable_KvdZ9xqCvRDhuD_fu6RPHA_RMHfewDw';

export type AuthenticatedSupabaseUser = User & { email: string };

export interface ServerAuthResult {
  user: AuthenticatedSupabaseUser | null;
  accessToken: string | null;
  error: string | null;
  status: number;
  code: string;
  debug?: {
    requestPath: string;
    normalizedSupabaseOrigin: string;
    rawSupabaseUrlShape: string;
    hasAuthHeader: boolean;
    hasFallbackToken: boolean;
    cookieNames: string[];
    upstreamError?: string;
  };
}

export function cleanEnvValue(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\\r|\\n/g, '')
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

export function normalizeSupabaseBaseUrl(
  rawUrl?: unknown,
  fallbackUrl: string = FALLBACK_SUPABASE_URL
): string {
  const cleaned = cleanEnvValue(rawUrl);
  if (
    !cleaned ||
    cleaned.includes('placeholder-url') ||
    cleaned.includes('your-project')
  ) {
    return fallbackUrl;
  }

  const withProto = /^https?:\/\//i.test(cleaned)
    ? cleaned
    : `https://${cleaned.replace(/^\/+/, '')}`;

  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallbackUrl;
    }
    // Supabase clients expect ONLY the project origin (e.g. https://<ref>.supabase.co),
    // never suffixes like /rest/v1, /auth/v1, /storage/v1, or trailing slashes.
    return parsed.origin;
  } catch {
    return fallbackUrl;
  }
}

function describeSupabaseUrlShape(rawUrl?: unknown): string {
  const cleaned = cleanEnvValue(rawUrl);
  if (!cleaned) return 'empty';
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const parsed = new URL(withProto);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname || '/'}`;
  } catch {
    return `unparseable(len=${cleaned.length})`;
  }
}

export function getSupabasePublicConfig() {
  const rawUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
  const url = normalizeSupabaseBaseUrl(rawUrl, FALLBACK_SUPABASE_URL);
  const rawAnon = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const anonKey =
    rawAnon && !rawAnon.includes('placeholder-anon-key') && !rawAnon.includes('your-')
      ? rawAnon
      : FALLBACK_SUPABASE_ANON_KEY;
  const serviceKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const hasUsableServiceKey = Boolean(
    serviceKey &&
      !serviceKey.includes('placeholder-service-key') &&
      !serviceKey.includes('your-')
  );
  return {
    url,
    rawUrlDiagnostic: describeSupabaseUrlShape(rawUrl),
    anonKey,
    serviceKey,
    hasUsableServiceKey,
  };
}

export function createUserScopedSupabaseClient(accessToken?: string | null): SupabaseClient | null {
  if (!accessToken || !accessToken.trim()) return null;
  const { url, anonKey } = getSupabasePublicConfig();
  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
      },
    },
  });
}

function isAnonOrEmptyToken(token: string, anonKey: string): boolean {
  const clean = token.trim();
  if (!clean) return true;
  if (anonKey && clean === anonKey) return true;
  if (clean.startsWith('sb_publishable_') || clean.startsWith('sb_secret_')) return true;
  return false;
}

function isConfirmedAuthTokenError(err: any): boolean {
  const status = Number(err?.status || 0);
  const msg = String(err?.message || '').toLowerCase();
  if (
    msg.includes('invalid path') ||
    msg.includes('requested path') ||
    msg.includes('pgrst125') ||
    msg.includes('invalid api key') ||
    msg.includes('apikey') ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout')
  ) {
    return false;
  }
  if (status === 401 || status === 403) return true;
  return (
    msg.includes('jwt') ||
    msg.includes('expired') ||
    msg.includes('bad_jwt') ||
    msg.includes('session_not_found') ||
    msg.includes('user not found') ||
    msg.includes('invalid token') ||
    msg.includes('unable to parse')
  );
}

function isUrlOrPathRoutingError(err: any): boolean {
  const status = Number(err?.status || 0);
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 404 ||
    code === 'PGRST125' ||
    msg.includes('invalid path') ||
    msg.includes('requested path is invalid') ||
    msg.includes('pgrst125')
  );
}

async function verifyTokenDirectlyAgainstAuthEndpoint(
  baseOrigin: string,
  apiKey: string,
  token: string
): Promise<{ user: User | null; error: any; infraError: string | null }> {
  try {
    const cleanOrigin = normalizeSupabaseBaseUrl(baseOrigin, FALLBACK_SUPABASE_URL);
    const targetUrl = `${cleanOrigin}/auth/v1/user`;
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
    });
    const text = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.ok && data && data.id) {
      return { user: data as User, error: null, infraError: null };
    }
    const errObj = {
      status: res.status,
      code: data?.error_code || data?.code,
      message: data?.msg || data?.message || data?.error || text || `HTTP ${res.status}`,
    };
    if (isConfirmedAuthTokenError(errObj)) {
      return { user: null, error: errObj, infraError: null };
    }
    return {
      user: null,
      error: null,
      infraError: `${errObj.message} (status=${res.status}, url=${targetUrl})`,
    };
  } catch (err: any) {
    return {
      user: null,
      error: null,
      infraError: err?.message || 'Errore di rete verso Supabase /auth/v1/user',
    };
  }
}

async function verifyTokenViaSupabase(
  token: string,
  requestPath: string
): Promise<{ user: User | null; error: any; infraError: string | null }> {
  const { url, rawUrlDiagnostic, anonKey, serviceKey, hasUsableServiceKey } =
    getSupabasePublicConfig();

  const trySdkVerify = async (targetOrigin: string, key: string, label: string) => {
    try {
      const client = createClient(targetOrigin, key, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const res = await client.auth.getUser(token);
      if (!res.error && res.data?.user) {
        return { user: res.data.user, error: null, infraError: null, rawErr: null };
      }
      if (res.error && isConfirmedAuthTokenError(res.error)) {
        return { user: null, error: res.error, infraError: null, rawErr: res.error };
      }
      console.warn('[serverAuth] Supabase SDK auth.getUser non-confirmed error:', {
        label,
        requestPath,
        targetOrigin,
        rawUrlDiagnostic,
        status: (res.error as any)?.status,
        code: (res.error as any)?.code,
        message: res.error?.message,
      });
      return {
        user: null,
        error: null,
        infraError: res.error?.message || 'Impossibile verificare il token su Supabase Auth.',
        rawErr: res.error,
      };
    } catch (err: any) {
      console.warn('[serverAuth] Supabase SDK auth.getUser exception:', {
        label,
        requestPath,
        targetOrigin,
        rawUrlDiagnostic,
        message: err?.message,
      });
      return {
        user: null,
        error: null,
        infraError: err?.message || 'Errore di connessione a Supabase Auth.',
        rawErr: err,
      };
    }
  };

  let lastResult: { user: User | null; error: any; infraError: string | null; rawErr: any } | null = null;

  if (hasUsableServiceKey) {
    const svcAttempt = await trySdkVerify(url, serviceKey, 'service_role');
    if (svcAttempt.user || svcAttempt.error) return svcAttempt;
    lastResult = svcAttempt;
  }

  const anonAttempt = await trySdkVerify(url, anonKey, 'anon_public');
  if (anonAttempt.user || anonAttempt.error) return anonAttempt;
  lastResult = anonAttempt;

  // If the configured env URL failed due to path routing or host misconfiguration, retry on canonical project origin + direct /auth/v1/user
  const fallbackOrigin =
    url !== FALLBACK_SUPABASE_URL || isUrlOrPathRoutingError(lastResult?.rawErr)
      ? FALLBACK_SUPABASE_URL
      : url;

  if (fallbackOrigin !== url) {
    console.warn('[serverAuth] Retrying token verification against fallback project origin:', {
      requestPath,
      configuredOrigin: url,
      fallbackOrigin,
      rawUrlDiagnostic,
    });
    const fbSdkAttempt = await trySdkVerify(fallbackOrigin, anonKey, 'fallback_origin');
    if (fbSdkAttempt.user || fbSdkAttempt.error) return fbSdkAttempt;
    lastResult = fbSdkAttempt;
  }

  const directRes = await verifyTokenDirectlyAgainstAuthEndpoint(
    fallbackOrigin,
    anonKey,
    token
  );
  if (directRes.user || directRes.error) {
    return directRes;
  }

  return {
    user: null,
    error: null,
    infraError:
      directRes.infraError ||
      lastResult?.infraError ||
      'Impossibile verificare il token su Supabase Auth.',
  };
}

async function authenticateFromSsrCookies(
  req: NextRequest,
  requestPath: string
): Promise<{
  user: User | null;
  accessToken: string | null;
}> {
  const { url, anonKey } = getSupabasePublicConfig();
  try {
    const ssrClient = createServerClient(url, anonKey, {
      cookies: {
        get(name: string) {
          return req.cookies.get(name)?.value;
        },
        set() {},
        remove() {},
      },
    });
    const { data: userData, error: userErr } = await ssrClient.auth.getUser();
    if (!userErr && userData?.user) {
      const { data: sessData } = await ssrClient.auth
        .getSession()
        .catch(() => ({ data: { session: null } }));
      return {
        user: userData.user,
        accessToken: sessData?.session?.access_token || null,
      };
    }
    if (userErr) {
      console.warn('[serverAuth] SSR cookie auth did not yield active user:', {
        requestPath,
        normalizedOrigin: url,
        message: userErr.message,
      });
    }
  } catch (err: any) {
    console.warn('[serverAuth] SSR cookie auth exception:', {
      requestPath,
      normalizedOrigin: url,
      message: err?.message,
    });
  }
  return { user: null, accessToken: null };
}

/**
 * Authenticates Next.js API requests via Bearer JWT (`supabase.auth.getUser(token)`)
 * with automatic fallback to `@supabase/ssr` cookies and public anon JWT verification.
 * Always normalizes Supabase URLs to their clean project origin and logs path/URL diagnostics.
 */
export async function authenticateSupabaseRequest(
  req: NextRequest,
  options?: {
    fallbackToken?: unknown;
    missingTokenMessage?: string;
  }
): Promise<ServerAuthResult> {
  const requestPath = req.nextUrl?.pathname || req.url || '(unknown-path)';
  const { url, rawUrlDiagnostic, anonKey } = getSupabasePublicConfig();
  const authHeader = req.headers.get('authorization') || '';
  const headerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyToken =
    typeof options?.fallbackToken === 'string'
      ? options.fallbackToken.trim()
      : '';

  const candidateToken = !isAnonOrEmptyToken(headerToken, anonKey)
    ? headerToken
    : !isAnonOrEmptyToken(bodyToken, anonKey)
    ? bodyToken
    : '';

  const cookieNames = req.cookies.getAll().map((c) => c.name);
  let lastInfraError: string | null = null;
  let hadTokenFailure = false;

  if (candidateToken) {
    const verified = await verifyTokenViaSupabase(candidateToken, requestPath);
    if (verified.user) {
      if (!verified.user.email) {
        return {
          user: null,
          accessToken: null,
          error: 'Account Supabase privo di indirizzo email verificato.',
          status: 400,
          code: 'missing_user_email',
        };
      }
      return {
        user: { ...verified.user, email: verified.user.email },
        accessToken: candidateToken,
        error: null,
        status: 200,
        code: 'ok',
      };
    }
    if (verified.error) {
      hadTokenFailure = true;
    } else if (verified.infraError) {
      lastInfraError = verified.infraError;
    }
  }

  // Fallback to @supabase/ssr HTTP cookies if header token was omitted or stale
  const ssrAuth = await authenticateFromSsrCookies(req, requestPath);
  if (ssrAuth.user) {
    if (!ssrAuth.user.email) {
      return {
        user: null,
        accessToken: null,
        error: 'Account Supabase privo di indirizzo email verificato.',
        status: 400,
        code: 'missing_user_email',
      };
    }
    return {
      user: { ...ssrAuth.user, email: ssrAuth.user.email },
      accessToken: ssrAuth.accessToken || candidateToken || null,
      error: null,
      status: 200,
      code: 'ok',
    };
  }

  const diagnosticContext = {
    requestPath,
    normalizedSupabaseOrigin: url,
    rawSupabaseUrlShape: rawUrlDiagnostic,
    hasAuthHeader: Boolean(headerToken),
    hasFallbackToken: Boolean(bodyToken),
    cookieNames,
    upstreamError: lastInfraError || undefined,
  };

  if (lastInfraError && !hadTokenFailure) {
    console.error('[serverAuth] Auth service verification failed:', diagnosticContext);
    return {
      user: null,
      accessToken: null,
      error: `Errore di verifica autenticazione sul server: ${lastInfraError}`,
      status: 502,
      code: 'auth_service_error',
      debug: diagnosticContext,
    };
  }

  if (hadTokenFailure) {
    console.warn('[serverAuth] Session token rejected / expired:', diagnosticContext);
    return {
      user: null,
      accessToken: null,
      error: 'Sessione scaduta, rieffettua il login.',
      status: 401,
      code: 'session_expired',
      debug: diagnosticContext,
    };
  }

  console.warn('[serverAuth] Missing authentication token and SSR cookie:', diagnosticContext);
  return {
    user: null,
    accessToken: null,
    error:
      options?.missingTokenMessage ||
      "Autenticazione richiesta per completare l'operazione.",
    status: 401,
    code: 'auth_required',
    debug: diagnosticContext,
  };
}
