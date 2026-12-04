-- 2026-12-04: Fix broadcast_requests technical columns (volume_cm3, file_url, showcase_work_id),
-- ensure real order RLS visibility & identity sync, exclude SYSTEM_USER_PROFILE from order reads,
-- and enable REPLICA IDENTITY FULL for Realtime UPDATE events filtered by client_id.

BEGIN;

-- 1. Ensure all order technical columns exist on public.broadcast_requests
ALTER TABLE public.broadcast_requests
  ADD COLUMN IF NOT EXISTS request_id TEXT,
  ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS maker_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS volume_cm3 NUMERIC,
  ADD COLUMN IF NOT EXISTS file_url TEXT,
  ADD COLUMN IF NOT EXISTS showcase_work_id TEXT,
  ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'awaiting_maker',
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- 2. Auto-populate request_id & client_id BEFORE INSERT when authenticated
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
  IF auth.uid() IS NOT NULL AND NEW.client_id IS NULL AND COALESCE(NEW.status, '') <> 'SYSTEM_USER_PROFILE' THEN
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

-- 3. Backfill missing request_id / client_id on any earlier real order rows saved without client_id
UPDATE public.broadcast_requests
SET request_id = id
WHERE request_id IS NULL;

UPDATE public.broadcast_requests b
SET client_id = u.id
FROM auth.users u
WHERE b.client_id IS NULL
  AND COALESCE(b.id, '') NOT LIKE 'USER-PROFILE-%'
  AND COALESCE(b.status, '') <> 'SYSTEM_USER_PROFILE'
  AND b.client_email IS NOT NULL
  AND LOWER(TRIM(b.client_email)) = LOWER(TRIM(u.email));

-- 4. Keep Client SELECT RLS scoped to own requests and exclude SYSTEM_USER_PROFILE / USER-PROFILE-*
DROP POLICY IF EXISTS "Client reads only own broadcast requests" ON public.broadcast_requests;
CREATE POLICY "Client reads only own broadcast requests"
  ON public.broadcast_requests FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = client_id
    AND COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
    AND COALESCE(status, '') <> 'SYSTEM_USER_PROFILE'
  );

-- Keep Maker SELECT RLS scoped cleanly to real open pool or assigned/targeted orders
DROP POLICY IF EXISTS "Maker reads open pool or assigned broadcast requests" ON public.broadcast_requests;
CREATE POLICY "Maker reads open pool or assigned broadcast requests"
  ON public.broadcast_requests FOR SELECT
  TO authenticated
  USING (
    public.is_maker_user(auth.uid())
    AND COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
    AND COALESCE(status, '') NOT IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW', 'SYSTEM_USER_PROFILE', 'DELETED', 'CANCELLATA_DEFINITIVAMENTE')
    AND (
      (LOWER(COALESCE(status, '')) IN ('open', 'aperta', 'in attesa') AND maker_id IS NULL)
      OR auth.uid() = maker_id
      OR (
        notes IS NOT NULL
        AND LEFT(BTRIM(notes::text), 1) = '{'
        AND LOWER(COALESCE(notes::jsonb ->> 'targetCreatorId', '')) = LOWER(auth.uid()::text)
      )
    )
  );

-- 5. Enable REPLICA IDENTITY FULL + Realtime publication so UPDATE filtered by client_id pushes complete rows
ALTER TABLE public.broadcast_requests REPLICA IDENTITY FULL;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.broadcast_requests;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

COMMIT;
