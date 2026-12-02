import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';

const FALLBACK_SUPABASE_URL = 'https://oxvfrbpmelcpryksfcpz.supabase.co';
const FALLBACK_SUPABASE_ANON_KEY = 'sb_publishable_KvdZ9xqCvRDhuD_fu6RPHA_RMHfewDw';

export type AuthenticatedSupabaseUser = User & { email: string };

export interface ServerAuthResult {
  user: AuthenticatedSupabaseUser | null;
  accessToken: string | null;
  error: string | null;
  status: number;
  code: string;
}

export function getSupabasePublicConfig() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || FALLBACK_SUPABASE_URL).trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || FALLBACK_SUPABASE_ANON_KEY).trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const hasUsableServiceKey = Boolean(
    serviceKey && !serviceKey.includes('placeholder-service-key')
  );
  return { url, anonKey, serviceKey, hasUsableServiceKey };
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

async function verifyTokenViaSupabase(token: string) {
  const { url, anonKey, hasUsableServiceKey } = getSupabasePublicConfig();

  if (hasUsableServiceKey) {
    try {
      const res = await supabaseAdmin.auth.getUser(token);
      if (!res.error && res.data?.user) {
        return { user: res.data.user, error: null, infraError: null };
      }
      if (res.error && isConfirmedAuthTokenError(res.error)) {
        return { user: null, error: res.error, infraError: null };
      }
    } catch {
      // Fallback to public anon key getUser(jwt) verification
    }
  }

  try {
    const anonClient = createClient(url, anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    const res = await anonClient.auth.getUser(token);
    if (!res.error && res.data?.user) {
      return { user: res.data.user, error: null, infraError: null };
    }
    if (res.error && isConfirmedAuthTokenError(res.error)) {
      return { user: null, error: res.error, infraError: null };
    }
    return {
      user: null,
      error: null,
      infraError: res.error?.message || 'Impossibile verificare il token su Supabase Auth.',
    };
  } catch (err: any) {
    return {
      user: null,
      error: null,
      infraError: err?.message || 'Errore di connessione a Supabase Auth.',
    };
  }
}

async function authenticateFromSsrCookies(req: NextRequest): Promise<{
  user: User | null;
  accessToken: string | null;
}> {
  try {
    const { url, anonKey } = getSupabasePublicConfig();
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
      const { data: sessData } = await ssrClient.auth.getSession().catch(() => ({ data: { session: null } }));
      return {
        user: userData.user,
        accessToken: sessData?.session?.access_token || null,
      };
    }
  } catch {
    // No usable SSR cookie session
  }
  return { user: null, accessToken: null };
}

/**
 * Authenticates Next.js API requests via Bearer JWT (`supabase.auth.getUser(token)`)
 * with automatic fallback to `@supabase/ssr` cookies and public anon JWT verification.
 * Distinguishes actual missing/expired sessions (401) from infra/config errors (502).
 */
export async function authenticateSupabaseRequest(
  req: NextRequest,
  options?: {
    fallbackToken?: unknown;
    missingTokenMessage?: string;
  }
): Promise<ServerAuthResult> {
  const { anonKey } = getSupabasePublicConfig();
  const authHeader = req.headers.get('authorization') || '';
  const headerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyToken = typeof options?.fallbackToken === 'string' ? options.fallbackToken.trim() : '';

  const candidateToken = !isAnonOrEmptyToken(headerToken, anonKey)
    ? headerToken
    : !isAnonOrEmptyToken(bodyToken, anonKey)
    ? bodyToken
    : '';

  let lastInfraError: string | null = null;
  let hadTokenFailure = false;

  if (candidateToken) {
    const verified = await verifyTokenViaSupabase(candidateToken);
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
  const ssrAuth = await authenticateFromSsrCookies(req);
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

  if (lastInfraError && !hadTokenFailure) {
    return {
      user: null,
      accessToken: null,
      error: `Errore di verifica autenticazione sul server: ${lastInfraError}`,
      status: 502,
      code: 'auth_service_error',
    };
  }

  if (hadTokenFailure) {
    return {
      user: null,
      accessToken: null,
      error: 'Sessione scaduta, rieffettua il login.',
      status: 401,
      code: 'session_expired',
    };
  }

  return {
    user: null,
    accessToken: null,
    error: options?.missingTokenMessage || 'Autenticazione richiesta per completare l\'operazione.',
    status: 401,
    code: 'auth_required',
  };
}
