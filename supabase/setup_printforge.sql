-- =========================================================================
-- PRINTFORGE 3D MARKETPLACE - SETUP TABELLE SUPABASE CLOUD (RLS ISOLATE)
-- =========================================================================
-- Esegui questo script nel "SQL Editor" del tuo progetto Supabase per creare
-- (o aggiornare) le tabelle condivise con isolamento rigoroso per account
-- (client_id / maker_id) e chat 1-a-1 per singolo lavoro (request_id).
-- =========================================================================

-- 1. Tabella Ruoli Utente Autenticati
CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('client', 'creator', 'maker')),
  email TEXT,
  full_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own role" ON public.user_roles;
CREATE POLICY "Users read own role"
  ON public.user_roles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own role" ON public.user_roles;
CREATE POLICY "Users insert own role"
  ON public.user_roles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own role" ON public.user_roles;
CREATE POLICY "Users update own role"
  ON public.user_roles FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.is_maker_user(uid UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    uid IS NOT NULL AND (
      LOWER(COALESCE((auth.jwt() -> 'user_metadata' ->> 'role'), '')) IN ('creator', 'maker')
      OR EXISTS (
        SELECT 1
        FROM public.user_roles ur
        WHERE ur.user_id = uid
          AND LOWER(ur.role) IN ('creator', 'maker')
      )
    ),
    FALSE
  );
$$;

-- 2. Tabella Richieste Broadcast (RFP)
CREATE TABLE IF NOT EXISTS public.broadcast_requests (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  client_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  maker_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  title TEXT NOT NULL,
  client_name TEXT,
  client_city TEXT,
  client_email TEXT,
  material TEXT,
  color TEXT,
  color_hex TEXT,
  tolerance TEXT,
  infill TEXT,
  quantity TEXT,
  dimensions TEXT,
  volume_cm3 NUMERIC,
  budget TEXT,
  notes TEXT,
  status TEXT DEFAULT 'open',
  file_name TEXT,
  maker_name TEXT,
  packlink_reference TEXT,
  shipping_label_url TEXT,
  tracking_number TEXT,
  shipping_carrier TEXT DEFAULT 'UPS Standard',
  stripe_payment_intent_id TEXT,
  escrow_room_id TEXT,
  transfer_group TEXT,
  maker_payout_amount NUMERIC(10, 2),
  stripe_transfer_id TEXT,
  released_at TIMESTAMPTZ,
  shipping_status TEXT NOT NULL DEFAULT 'pending',
  tracking_url TEXT,
  disputed_at TIMESTAMPTZ,
  dispute_reason TEXT,
  escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
  payment_status TEXT NOT NULL DEFAULT 'awaiting_maker',
  paid_at TIMESTAMPTZ,
  shipping_address JSONB
);

ALTER TABLE public.broadcast_requests
  ADD COLUMN IF NOT EXISTS request_id TEXT,
  ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS maker_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS volume_cm3 NUMERIC,
  ADD COLUMN IF NOT EXISTS file_url TEXT,
  ADD COLUMN IF NOT EXISTS showcase_work_id TEXT,
  ADD COLUMN IF NOT EXISTS escrow_room_id TEXT,
  ADD COLUMN IF NOT EXISTS transfer_group TEXT,
  ADD COLUMN IF NOT EXISTS maker_payout_amount NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
  ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS shipping_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS tracking_url TEXT,
  ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispute_reason TEXT,
  ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'awaiting_maker',
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

UPDATE public.broadcast_requests SET request_id = id WHERE request_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_requests_request_id
  ON public.broadcast_requests (request_id)
  WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_client_id
  ON public.broadcast_requests (client_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_maker_id
  ON public.broadcast_requests (maker_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.sync_broadcast_request_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.request_id IS NULL OR BTRIM(NEW.request_id) = '' THEN
    NEW.request_id := NEW.id;
  END IF;
  IF auth.uid() IS NOT NULL AND NEW.client_id IS NULL THEN
    NEW.client_id := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_broadcast_requests_sync_identity ON public.broadcast_requests;
CREATE TRIGGER trg_broadcast_requests_sync_identity
  BEFORE INSERT ON public.broadcast_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_broadcast_request_identity();

-- 3. Abilita RLS rigorosa su public.broadcast_requests
ALTER TABLE public.broadcast_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Lettura pubblica richieste" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Inserimento pubblico richieste" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Aggiornamento pubblico richieste" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Client reads only own broadcast requests" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Maker reads open pool or assigned broadcast requests" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Public catalog works and certified reviews are readable" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Authenticated user inserts own broadcast request" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Client owner updates own broadcast request" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Maker claims open unassigned broadcast request" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Assigned maker updates own assigned broadcast request" ON public.broadcast_requests;
DROP POLICY IF EXISTS "Client owner deletes own broadcast request" ON public.broadcast_requests;

CREATE POLICY "Client reads only own broadcast requests"
  ON public.broadcast_requests FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = client_id
    AND COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
    AND COALESCE(status, '') <> 'SYSTEM_USER_PROFILE'
  );

CREATE POLICY "Maker reads open pool or assigned broadcast requests"
  ON public.broadcast_requests FOR SELECT
  TO authenticated
  USING (
    public.is_maker_user(auth.uid())
    AND COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
    AND COALESCE(status, '') NOT IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW', 'SYSTEM_USER_PROFILE', 'DELETED', 'CANCELLATA_DEFINITIVAMENTE')
    AND (
      (LOWER(COALESCE(status, '')) = 'open' AND maker_id IS NULL)
      OR auth.uid() = maker_id
    )
  );

CREATE POLICY "Public catalog works and certified reviews are readable"
  ON public.broadcast_requests FOR SELECT
  USING (
    COALESCE(status, '') IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW')
    OR COALESCE(id, '') LIKE 'WORK-%'
    OR COALESCE(id, '') LIKE 'REV-%'
  );

CREATE POLICY "Authenticated user inserts own broadcast request"
  ON public.broadcast_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = client_id
  );

CREATE POLICY "Client owner updates own broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = client_id)
  WITH CHECK (auth.uid() = client_id);

CREATE POLICY "Maker claims open unassigned broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (
    public.is_maker_user(auth.uid())
    AND LOWER(COALESCE(status, '')) = 'open'
    AND maker_id IS NULL
  )
  WITH CHECK (
    auth.uid() = maker_id
  );

CREATE POLICY "Assigned maker updates own assigned broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = maker_id)
  WITH CHECK (auth.uid() = maker_id);

CREATE POLICY "Client owner deletes own broadcast request"
  ON public.broadcast_requests FOR DELETE
  TO authenticated
  USING (auth.uid() = client_id);

-- 4. Tabella dedicata ai messaggi chat 1-a-1 isolati per singolo request_id
CREATE TABLE IF NOT EXISTS public.deal_chat_messages (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.broadcast_requests(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  maker_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('client', 'creator', 'maker', 'system')),
  sender_name TEXT NOT NULL,
  sender_email TEXT,
  body TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  photo_name TEXT,
  photo_size TEXT,
  attachment JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_deal_chat_messages_request_id
  ON public.deal_chat_messages (request_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_deal_chat_messages_participants
  ON public.deal_chat_messages (client_id, maker_id);

ALTER TABLE public.deal_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Participants read single job private chat" ON public.deal_chat_messages;
DROP POLICY IF EXISTS "Participants insert single job private chat" ON public.deal_chat_messages;

CREATE POLICY "Participants read single job private chat"
  ON public.deal_chat_messages FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND (auth.uid() = client_id OR auth.uid() = maker_id)
    AND EXISTS (
      SELECT 1
      FROM public.broadcast_requests r
      WHERE r.id = deal_chat_messages.request_id
        AND (r.client_id = auth.uid() OR r.maker_id = auth.uid())
    )
  );

CREATE POLICY "Participants insert single job private chat"
  ON public.deal_chat_messages FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = sender_id
    AND EXISTS (
      SELECT 1
      FROM public.broadcast_requests r
      WHERE r.id = deal_chat_messages.request_id
        AND r.client_id = deal_chat_messages.client_id
        AND (r.client_id = auth.uid() OR r.maker_id = auth.uid())
    )
  );

-- 5. Abilita replica Realtime per richieste e messaggi chat
ALTER TABLE public.broadcast_requests REPLICA IDENTITY FULL;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.broadcast_requests;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.deal_chat_messages;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- 6. Colonne Verifica Stripe Connect & Payout su public.profiles (se la tabella esiste)
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    ALTER TABLE public.profiles
      ADD COLUMN IF NOT EXISTS payout_verified BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS stripe_charges_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS stripe_payouts_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS stripe_details_submitted BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS bank_account_holder TEXT,
      ADD COLUMN IF NOT EXISTS iban_masked TEXT,
      ADD COLUMN IF NOT EXISTS iban_country TEXT,
      ADD COLUMN IF NOT EXISTS stripe_verified_at TIMESTAMPTZ;
  END IF;
END $$;
