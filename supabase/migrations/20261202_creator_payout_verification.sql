-- =========================================================================
-- PRINTFORGE - CREATOR PAYOUT & STRIPE CONNECT VERIFICATION COLUMNS
-- =========================================================================
-- Aggiunge stato verificato Stripe Connect sui profili Creator (payout_verified
-- e stripe_payouts_enabled) per bloccare trasferimenti verso conti non verificati.
-- =========================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS payout_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS stripe_charges_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS stripe_payouts_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS stripe_details_submitted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bank_account_holder TEXT,
  ADD COLUMN IF NOT EXISTS iban_masked TEXT,
  ADD COLUMN IF NOT EXISTS iban_country TEXT,
  ADD COLUMN IF NOT EXISTS stripe_verified_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_profiles_stripe_account_id
  ON public.profiles (stripe_account_id)
  WHERE stripe_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_payout_verified
  ON public.profiles (payout_verified, stripe_payouts_enabled);

-- Garantisce coerenza: payout_verified è TRUE solo se stripe_payouts_enabled e stripe_details_submitted sono TRUE
UPDATE public.profiles
SET payout_verified = (
  COALESCE(stripe_payouts_enabled, FALSE) = TRUE
  AND COALESCE(stripe_details_submitted, FALSE) = TRUE
)
WHERE stripe_account_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
