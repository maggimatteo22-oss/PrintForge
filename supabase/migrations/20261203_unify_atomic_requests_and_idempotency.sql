-- 2026-12-03: Single source of truth RLS policies, Showcase artwork idempotency (client_id, showcase_work_id), and Realtime reliability

BEGIN;

-- 1. Add canonical showcase_work_id column for atomic deduplication and Showcase -> Creator lookup
ALTER TABLE public.broadcast_requests
  ADD COLUMN IF NOT EXISTS showcase_work_id TEXT;

-- Backfill showcase_work_id from existing notes JSON if present
DO $$
BEGIN
  UPDATE public.broadcast_requests b
  SET showcase_work_id = NULLIF(BTRIM(b.notes::jsonb ->> 'showcaseWorkId'), '')
  WHERE b.showcase_work_id IS NULL
    AND b.notes IS NOT NULL
    AND LEFT(BTRIM(b.notes::text), 1) = '{'
    AND NULLIF(BTRIM(b.notes::jsonb ->> 'showcaseWorkId'), '') IS NOT NULL;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- 2. Deduplicate any pre-existing active duplicate requests per (client_id, showcase_work_id)
-- Keeps the most advanced / latest row and archives earlier open duplicates so unique index applies cleanly.
DO $$
DECLARE
  dup_row RECORD;
BEGIN
  FOR dup_row IN
    SELECT id
    FROM (
      SELECT
        id,
        ROW_NUMBER() OVER (
          PARTITION BY client_id, showcase_work_id
          ORDER BY
            COALESCE(escrow_paid, FALSE) DESC,
            (maker_id IS NOT NULL) DESC,
            created_at DESC,
            id DESC
        ) AS rn
      FROM public.broadcast_requests
      WHERE client_id IS NOT NULL
        AND showcase_work_id IS NOT NULL
        AND BTRIM(showcase_work_id) <> ''
        AND COALESCE(status, '') NOT IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW', 'SYSTEM_USER_PROFILE', 'DELETED', 'CANCELLATA_DEFINITIVAMENTE')
        AND UPPER(COALESCE(status, '')) NOT LIKE '%COMPLETAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%CONSEGNAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%SVINCOLAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%ARCHIVIAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%RIMBORSAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%CANCELLAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%RIFIUTAT%'
        AND UPPER(COALESCE(status, '')) NOT LIKE '%REJECTED%'
    ) ranked
    WHERE ranked.rn > 1
  LOOP
    DELETE FROM public.broadcast_requests WHERE id = dup_row.id AND COALESCE(escrow_paid, FALSE) = FALSE;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_showcase_work_id
  ON public.broadcast_requests (showcase_work_id)
  WHERE showcase_work_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_requests_unique_active_showcase
  ON public.broadcast_requests (client_id, showcase_work_id)
  WHERE client_id IS NOT NULL
    AND showcase_work_id IS NOT NULL
    AND BTRIM(showcase_work_id) <> ''
    AND COALESCE(status, '') NOT IN ('PORTFOLIO_WORK', 'CERTIFIED_REVIEW', 'SYSTEM_USER_PROFILE', 'DELETED', 'CANCELLATA_DEFINITIVAMENTE')
    AND UPPER(COALESCE(status, '')) NOT LIKE '%COMPLETAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%CONSEGNAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%SVINCOLAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%ARCHIVIAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%RIMBORSAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%CANCELLAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%RIFIUTAT%'
    AND UPPER(COALESCE(status, '')) NOT LIKE '%REJECTED%';

-- 3. Make is_maker_user check user_metadata, user_roles, AND profiles reliably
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
      OR EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = uid
          AND LOWER(COALESCE(p.role, '')) IN ('creator', 'maker')
      )
    ),
    FALSE
  );
$$;

-- 4. Ensure Creators always read ALL open unassigned pool requests AND requests targeted/assigned to them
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

-- 5. Allow targeted Creator to accept a direct showcase request where maker_id was pre-filled or null
DROP POLICY IF EXISTS "Maker claims open unassigned broadcast request" ON public.broadcast_requests;
CREATE POLICY "Maker claims open unassigned broadcast request"
  ON public.broadcast_requests FOR UPDATE
  TO authenticated
  USING (
    public.is_maker_user(auth.uid())
    AND LOWER(COALESCE(status, '')) IN ('open', 'aperta', 'in attesa')
    AND (maker_id IS NULL OR auth.uid() = maker_id)
  )
  WITH CHECK (
    auth.uid() = maker_id
  );

-- 6. Ensure Realtime publication is active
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

COMMIT;
