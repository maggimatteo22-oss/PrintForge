import { createClient } from '@supabase/supabase-js';
import { cleanEnvValue, FALLBACK_SUPABASE_URL, normalizeSupabaseBaseUrl } from '@/lib/supabase/serverAuth';

// Privileged client for server-side actions, background jobs, webhooks and smart matching.
// Always normalize URL to its clean origin (prevents /rest/v1 PGRST125 routing failures).
const adminUrl = normalizeSupabaseBaseUrl(
  process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL,
  FALLBACK_SUPABASE_URL
);
const adminKey =
  cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
  'placeholder-service-key';

export const supabaseAdmin = createClient(adminUrl, adminKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});
