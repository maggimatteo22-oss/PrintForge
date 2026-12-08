-- =========================================================================
-- 2026-12-08: Separate Charges & Transfers Escrow Release on Delivery
-- Idempotent migration aligned strictly with public.broadcast_requests
-- (no references to non-existent tables such as public.orders / public.escrow_rooms).
-- Protected against 42P01 (undefined_table) and 42703 (undefined_column).
-- =========================================================================

BEGIN;

DO $$
DECLARE
  has_table BOOLEAN := FALSE;
  has_id BOOLEAN := FALSE;
  has_status BOOLEAN := FALSE;
  has_escrow_room_id BOOLEAN := FALSE;
  has_transfer_group BOOLEAN := FALSE;
  has_stripe_transfer_id BOOLEAN := FALSE;
  has_shipping_status BOOLEAN := FALSE;
  has_packlink_ref BOOLEAN := FALSE;
  has_tracking_num BOOLEAN := FALSE;
  has_payment_intent BOOLEAN := FALSE;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'broadcast_requests'
  ) INTO has_table;

  IF NOT has_table OR to_regclass('public.broadcast_requests') IS NULL THEN
    RAISE NOTICE 'Tabella public.broadcast_requests non presente: migrazione 20261208 saltata senza errori.';
    RETURN;
  END IF;

  -- 1. Aggiunta idempotente delle colonne Escrow / Transfer / Tracking / Shipping / Dispute
  EXECUTE $ddl$
    ALTER TABLE public.broadcast_requests
      ADD COLUMN IF NOT EXISTS escrow_room_id TEXT,
      ADD COLUMN IF NOT EXISTS transfer_group TEXT,
      ADD COLUMN IF NOT EXISTS maker_payout_amount NUMERIC(10, 2),
      ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
      ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS shipping_status TEXT NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS tracking_url TEXT,
      ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS dispute_reason TEXT,
      ADD COLUMN IF NOT EXISTS request_id TEXT,
      ADD COLUMN IF NOT EXISTS packlink_reference TEXT,
      ADD COLUMN IF NOT EXISTS shipping_label_url TEXT,
      ADD COLUMN IF NOT EXISTS tracking_number TEXT,
      ADD COLUMN IF NOT EXISTS shipping_carrier TEXT,
      ADD COLUMN IF NOT EXISTS shipping_address JSONB,
      ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT,
      ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'awaiting_maker',
      ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ
  $ddl$;

  -- 2. Verifica esplicita delle colonne effettivamente presenti in information_schema
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'id'
  ) INTO has_id;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'status'
  ) INTO has_status;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'escrow_room_id'
  ) INTO has_escrow_room_id;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'transfer_group'
  ) INTO has_transfer_group;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'stripe_transfer_id'
  ) INTO has_stripe_transfer_id;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'shipping_status'
  ) INTO has_shipping_status;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'packlink_reference'
  ) INTO has_packlink_ref;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'tracking_number'
  ) INTO has_tracking_num;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcast_requests' AND column_name = 'stripe_payment_intent_id'
  ) INTO has_payment_intent;

  -- 3. Indici idempotenti creati solo se la relativa colonna esiste
  IF has_stripe_transfer_id THEN
    EXECUTE $idx$
      CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_requests_stripe_transfer_id
        ON public.broadcast_requests (stripe_transfer_id)
        WHERE stripe_transfer_id IS NOT NULL AND BTRIM(stripe_transfer_id) <> ''
    $idx$;
  END IF;

  IF has_shipping_status THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_requests_shipping_status
        ON public.broadcast_requests (shipping_status)
    $idx$;
  END IF;

  IF has_escrow_room_id THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_requests_escrow_room_id
        ON public.broadcast_requests (escrow_room_id)
        WHERE escrow_room_id IS NOT NULL
    $idx$;
  END IF;

  IF has_transfer_group THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_requests_transfer_group
        ON public.broadcast_requests (transfer_group)
        WHERE transfer_group IS NOT NULL
    $idx$;
  END IF;

  IF has_packlink_ref THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_packlink_ref
        ON public.broadcast_requests (packlink_reference)
        WHERE packlink_reference IS NOT NULL
    $idx$;
  END IF;

  IF has_tracking_num THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_tracking
        ON public.broadcast_requests (tracking_number)
        WHERE tracking_number IS NOT NULL
    $idx$;
  END IF;

  IF has_payment_intent THEN
    EXECUTE $idx$
      CREATE INDEX IF NOT EXISTS idx_broadcast_requests_payment_intent_id
        ON public.broadcast_requests (stripe_payment_intent_id)
        WHERE stripe_payment_intent_id IS NOT NULL
    $idx$;
  END IF;

  -- 4. Backfill sicuro di escrow_room_id e transfer_group solo sugli ordini reali
  IF has_id AND has_status AND has_escrow_room_id AND has_transfer_group THEN
    BEGIN
      EXECUTE $upd$
        UPDATE public.broadcast_requests
        SET
          escrow_room_id = COALESCE(NULLIF(BTRIM(escrow_room_id), ''), id),
          transfer_group = COALESCE(NULLIF(BTRIM(transfer_group), ''), 'ESCROW_ORDER_' || id)
        WHERE COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
          AND COALESCE(id, '') NOT LIKE 'WORK-%'
          AND COALESCE(id, '') NOT LIKE 'REV-%'
          AND COALESCE(id, '') NOT LIKE 'REVIEW-%'
          AND COALESCE(status, '') NOT IN (
            'SYSTEM_USER_PROFILE',
            'PORTFOLIO_WORK',
            'CERTIFIED_REVIEW',
            'SYSTEM_CHAT',
            'CHAT_MESSAGE',
            'DELETED',
            'CANCELLATA_DEFINITIVAMENTE'
          )
          AND (
            NULLIF(BTRIM(escrow_room_id), '') IS NULL
            OR NULLIF(BTRIM(transfer_group), '') IS NULL
          )
      $upd$;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Backfill escrow_room_id/transfer_group saltato per una riga legacy incompleta: %', SQLERRM;
    END;
  END IF;

  -- 5. Allineamento sicuro shipping_status su ordini gia' in disputa, consegnati/svincolati o spediti
  IF has_id AND has_status AND has_shipping_status AND has_stripe_transfer_id THEN
    BEGIN
      EXECUTE $upd$
        UPDATE public.broadcast_requests
        SET shipping_status = CASE
          WHEN UPPER(COALESCE(status, '')) ~ 'DISPUT|CONTESTAZION|ARBITRAT'
            OR LOWER(COALESCE(status, '')) = 'disputed'
            THEN 'disputed'
          WHEN NULLIF(BTRIM(stripe_transfer_id), '') IS NOT NULL
            OR LOWER(COALESCE(status, '')) = 'completed'
            OR UPPER(COALESCE(status, '')) ~ 'CONSEGNAT|COMPLETAT|SVINCOLAT'
            THEN 'delivered'
          WHEN UPPER(COALESCE(status, '')) ~ 'IN CONSEGNA'
            THEN 'out_for_delivery'
          WHEN UPPER(COALESCE(status, '')) ~ 'SPEDIT|TRANSIT'
            THEN 'in_transit'
          ELSE shipping_status
        END
        WHERE COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
          AND COALESCE(id, '') NOT LIKE 'WORK-%'
          AND COALESCE(id, '') NOT LIKE 'REV-%'
          AND COALESCE(id, '') NOT LIKE 'REVIEW-%'
          AND COALESCE(status, '') NOT IN (
            'SYSTEM_USER_PROFILE',
            'PORTFOLIO_WORK',
            'CERTIFIED_REVIEW',
            'SYSTEM_CHAT',
            'CHAT_MESSAGE',
            'DELETED',
            'CANCELLATA_DEFINITIVAMENTE'
          )
          AND COALESCE(shipping_status, 'pending') = 'pending'
          AND (
            NULLIF(BTRIM(stripe_transfer_id), '') IS NOT NULL
            OR LOWER(COALESCE(status, '')) IN ('disputed', 'completed')
            OR UPPER(COALESCE(status, '')) ~ 'DISPUT|CONTESTAZION|ARBITRAT|CONSEGNAT|COMPLETAT|SVINCOLAT|IN CONSEGNA|SPEDIT|TRANSIT'
          )
      $upd$;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Backfill shipping_status saltato per una riga legacy incompleta: %', SQLERRM;
    END;
  END IF;
END $$;

-- 6. Ricarica schema cache di PostgREST per rendere subito visibili le nuove colonne alle API Next.js
NOTIFY pgrst, 'reload schema';

COMMIT;
