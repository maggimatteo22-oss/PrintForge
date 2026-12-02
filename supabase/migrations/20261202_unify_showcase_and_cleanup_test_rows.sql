-- 2026-12-02: Unify Vetrina 2D showcase orders in broadcast_requests & clean residual test/demo rows

BEGIN;

-- 1. Delete residual hardcoded test/demo requests and dummy gibberish rows
DELETE FROM public.broadcast_requests
WHERE id IN (
  'RFP-4120',
  'RFP-1044',
  'RFP-3891',
  'RFP-6482',
  'RFP-9821',
  'TEST-PING-1',
  'WORK-6188',
  'WORK-4777',
  'WORK-3949',
  'WORK-101',
  'WORK-102',
  'WORK-103'
)
OR LOWER(TRIM(COALESCE(title, ''))) IN ('nhvygu', 'raingr', 'diuf')
OR LOWER(TRIM(COALESCE(client_name, ''))) IN ('nhvygu', 'raingr', 'diuf');

-- 2. Backfill maker_id on existing open Vetrina 2D showcase requests when notes JSON contains a valid targetCreatorId UUID
DO $$
DECLARE
  r RECORD;
  parsed_json JSONB;
  candidate_maker TEXT;
BEGIN
  FOR r IN
    SELECT id, notes
    FROM public.broadcast_requests
    WHERE maker_id IS NULL
      AND status = 'open'
      AND notes IS NOT NULL
      AND LEFT(TRIM(notes::text), 1) = '{'
  LOOP
    BEGIN
      parsed_json := r.notes::jsonb;
      candidate_maker := NULLIF(TRIM(COALESCE(parsed_json->>'targetCreatorId', parsed_json->>'maker_id', '')), '');
      IF candidate_maker IS NOT NULL
         AND candidate_maker ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         AND (
           COALESCE((parsed_json->>'isDirectShowcase')::boolean, false)
           OR COALESCE((parsed_json->>'isShowcaseOrder')::boolean, false)
         ) THEN
        UPDATE public.broadcast_requests
        SET maker_id = candidate_maker::uuid
        WHERE id = r.id AND maker_id IS NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Ignore non-JSON or malformed rows safely
      NULL;
    END;
  END LOOP;
END $$;

COMMIT;
