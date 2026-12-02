-- =========================================================================
-- PRINTFORGE - PROFILES RLS POLICY FOR AUTHENTICATED SELF-UPSERT (auth.uid() = id)
-- =========================================================================
-- Ensures authenticated users can insert and update their own profile row
-- when client-side or SSR-scoped writes upsert IBAN/payout settings cleanly.
-- =========================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

NOTIFY pgrst, 'reload schema';
