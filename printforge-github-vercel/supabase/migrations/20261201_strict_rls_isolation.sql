-- =========================================================================
-- PRINTFORGE - ISOLAMENTO MULTI-TENANT, CHAT PER LAVORO & RLS RIGOROSE
-- =========================================================================
-- Esegui questo script nel SQL Editor del tuo progetto Supabase.
-- Tutte le istruzioni sono idempotenti e sicure da rieseguire.
-- =========================================================================

-- 1. Tabella ruoli utente autenticato (supporto affidabile per RLS Maker/Client)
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

-- 2. Funzione helper SECURITY DEFINER per verificare se l'utente autenticato è un Maker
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

-- 3. Aggiornamento tabella public.broadcast_requests con request_id, client_id, maker_id e stato pagamento Escrow permanente
ALTER TABLE public.broadcast_requests
  ADD COLUMN IF NOT EXISTS request_id TEXT,
  ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS maker_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'awaiting_maker',
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- Backfill stato pagamento Escrow permanente sui record già pagati
DO $$
BEGIN
  UPDATE public.broadcast_requests b
  SET
    escrow_paid = TRUE,
    payment_status = 'paid_in_escrow',
    paid_at = COALESCE(b.paid_at, b.created_at)
  WHERE b.escrow_paid = FALSE
    AND COALESCE(b.status, '') !~* 'RIMBORSAT'
    AND (
      UPPER(COALESCE(b.status, '')) LIKE '%PAGATA IN ESCROW%'
      OR (b.stripe_payment_intent_id IS NOT NULL AND b.stripe_payment_intent_id LIKE 'pi_%')
      OR (
        b.notes IS NOT NULL
        AND BTRIM(b.notes) LIKE '{%'
        AND (
          COALESCE(b.notes::jsonb ->> 'escrowPaid', '') = 'true'
          OR COALESCE(b.notes::jsonb ->> 'paymentStatus', '') = 'paid_in_escrow'
        )
      )
    );
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- Popola request_id sui record esistenti e aggiungi vincolo di unicità per singolo lavoro
UPDATE public.broadcast_requests
SET request_id = id
WHERE request_id IS NULL;

-- Backfill sicuro di client_id e maker_id dai record auth.users / notes (se presenti UUID validi)
UPDATE public.broadcast_requests b
SET client_id = u.id
FROM auth.users u
WHERE b.client_id IS NULL
  AND b.client_email IS NOT NULL
  AND LOWER(TRIM(b.client_email)) = LOWER(TRIM(u.email));

DO $$
BEGIN
  UPDATE public.broadcast_requests b
  SET client_id = NULLIF(BTRIM((b.notes::jsonb ->> 'userId')), '')::uuid
  WHERE b.client_id IS NULL
    AND b.notes IS NOT NULL
    AND BTRIM(b.notes) LIKE '{%'
    AND (b.notes::jsonb ->> 'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.id = (b.notes::jsonb ->> 'userId')::uuid
    );
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DO $$
BEGIN
  UPDATE public.broadcast_requests b
  SET maker_id = COALESCE(
    CASE
      WHEN (b.notes::jsonb ->> 'makerUserId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      THEN (b.notes::jsonb ->> 'makerUserId')::uuid
      ELSE NULL
    END,
    (SELECT u.id FROM auth.users u WHERE LOWER(TRIM(u.email)) = LOWER(TRIM(b.notes::jsonb ->> 'makerEmail')) LIMIT 1)
  )
  WHERE b.maker_id IS NULL
    AND b.notes IS NOT NULL
    AND BTRIM(b.notes) LIKE '{%';
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_requests_request_id
  ON public.broadcast_requests (request_id)
  WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_client_id
  ON public.broadcast_requests (client_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_maker_id
  ON public.broadcast_requests (maker_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_open_pool
  ON public.broadcast_requests (status, created_at DESC)
  WHERE maker_id IS NULL;

-- Trigger automatico su INSERT per garantire request_id e client_id = auth.uid()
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

-- 4. Policy RLS rigorose su public.broadcast_requests (rimozione policy pubbliche)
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

-- SELECT 1: Client autenticato legge SOLO le proprie richieste (client_id = auth.uid())
CREATE POLICY "Client reads only own broadcast requests"
  ON public.broadcast_requests FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = client_id
  );

-- SELECT 2: Maker autenticato legge SOLO le richieste aperte non assegnate (status = 'open') o assegnate a lui (maker_id = auth.uid())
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

-- SELECT 3: Vetrina pubblica 2D e recensioni certificate (mai richieste broadcast RFP o profili)
CREATE POLICY "Public catalog works and certified reviews are readable"
  ON public.broadcast_requests FOR SELECT
  USING (
    COALESCE(status, '') IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW')
    OR COALESCE(id, '') LIKE 'WORK-%'
    OR COALESCE(id, '') LIKE 'REV-%'
  );

-- INSERT: Solo utente autenticato con client_id = auth.uid()
CREATE POLICY "Authenticated user inserts own broadcast request"
  ON public.broadcast_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = client_id
  );

-- UPDATE 1: Client proprietario modifica solo le proprie richieste
CREATE POLICY "Client owner updates own broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = client_id)
  WITH CHECK (auth.uid() = client_id);

-- UPDATE 2: Maker autenticato può prendere in carico una richiesta aperta (maker_id NULL -> auth.uid())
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

-- UPDATE 3: Maker assegnato aggiorna stato/collaudo/chat della sola richiesta a lui assegnata
CREATE POLICY "Assigned maker updates own assigned broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = maker_id)
  WITH CHECK (auth.uid() = maker_id);

-- DELETE: Solo il client proprietario può eliminare la propria richiesta
CREATE POLICY "Client owner deletes own broadcast request"
  ON public.broadcast_requests FOR DELETE
  TO authenticated
  USING (auth.uid() = client_id);

-- 5. Tabella dedicata ai messaggi chat 1-a-1 isolati per singola richiesta (request_id)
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

-- SELECT: Solo client_id o maker_id della specifica richiesta possono leggere i messaggi di quel request_id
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

-- INSERT: Solo client_id o maker_id assegnato può inviare messaggi in quella specifica richiesta (sender_id = auth.uid())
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

-- 6. Replica Realtime sicura (governata da RLS per ogni connessione autenticata)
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
