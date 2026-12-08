-- =========================================================================
-- 2026-12-08: Separate Charges & Transfers Escrow Release on Delivery
-- Idempotent migration adding shipping_status, maker_payout_amount,
-- transfer_group, escrow_room_id, stripe_transfer_id, released_at, and
-- dispute lock fields to broadcast_requests (plus optional orders / escrow_rooms).
-- =========================================================================

BEGIN;

ALTER TABLE public.broadcast_requests
  ADD COLUMN IF NOT EXISTS escrow_room_id TEXT,
  ADD COLUMN IF NOT EXISTS transfer_group TEXT,
  ADD COLUMN IF NOT EXISTS maker_payout_amount NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
  ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS shipping_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS tracking_url TEXT,
  ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispute_reason TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_requests_stripe_transfer_id
  ON public.broadcast_requests (stripe_transfer_id)
  WHERE stripe_transfer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_shipping_status
  ON public.broadcast_requests (shipping_status);

CREATE INDEX IF NOT EXISTS idx_broadcast_requests_escrow_room_id
  ON public.broadcast_requests (escrow_room_id);

-- Backfill escrow_room_id and transfer_group on real order rows
UPDATE public.broadcast_requests
SET
  escrow_room_id = COALESCE(NULLIF(BTRIM(escrow_room_id), ''), id),
  transfer_group = COALESCE(NULLIF(BTRIM(transfer_group), ''), 'ESCROW_ORDER_' || id)
WHERE COALESCE(id, '') NOT LIKE 'USER-PROFILE-%'
  AND COALESCE(status, '') NOT IN ('SYSTEM_USER_PROFILE', 'PORTFOLIO_WORK', 'CERTIFIED_REVIEW')
  AND (escrow_room_id IS NULL OR transfer_group IS NULL);

-- Conditionally upgrade public.orders if present
DO $$
BEGIN
  IF to_regclass('public.orders') IS NOT NULL THEN
    ALTER TABLE public.orders
      ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT,
      ADD COLUMN IF NOT EXISTS escrow_room_id TEXT,
      ADD COLUMN IF NOT EXISTS transfer_group TEXT,
      ADD COLUMN IF NOT EXISTS maker_payout_amount NUMERIC(10, 2),
      ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
      ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS shipping_status TEXT NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS dispute_reason TEXT;

    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_stripe_transfer_id ON public.orders (stripe_transfer_id) WHERE stripe_transfer_id IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_orders_shipping_status ON public.orders (shipping_status)';
  END IF;
END $$;

-- Conditionally upgrade public.escrow_rooms if present
DO $$
BEGIN
  IF to_regclass('public.escrow_rooms') IS NOT NULL THEN
    ALTER TABLE public.escrow_rooms
      ADD COLUMN IF NOT EXISTS escrow_paid BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT,
      ADD COLUMN IF NOT EXISTS transfer_group TEXT,
      ADD COLUMN IF NOT EXISTS maker_payout_amount NUMERIC(10, 2),
      ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
      ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS shipping_status TEXT NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS dispute_reason TEXT;

    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_escrow_rooms_stripe_transfer_id ON public.escrow_rooms (stripe_transfer_id) WHERE stripe_transfer_id IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_escrow_rooms_shipping_status ON public.escrow_rooms (shipping_status)';
  END IF;
END $$;

COMMIT;
