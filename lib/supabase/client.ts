import { createBrowserClient } from '@supabase/ssr';

function normalizeBrowserSupabaseUrl(rawUrl?: string): string {
  const cleaned = String(rawUrl || '')
    .replace(/\\r|\\n|[\r\n]/g, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
  const fallback = 'https://oxvfrbpmelcpryksfcpz.supabase.co';
  if (!cleaned || cleaned.includes('placeholder-url') || cleaned.includes('your-project')) {
    return fallback;
  }
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    return new URL(withProto).origin;
  } catch {
    return fallback;
  }
}

export function createClient() {
  const url = normalizeBrowserSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey =
    (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim() ||
    'sb_publishable_KvdZ9xqCvRDhuD_fu6RPHA_RMHfewDw';
  return createBrowserClient(url, anonKey);
}
