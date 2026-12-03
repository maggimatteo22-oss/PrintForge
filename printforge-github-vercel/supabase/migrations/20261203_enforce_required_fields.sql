-- 2026-12-03: Enforce strict required-field validation in PostgreSQL on public.broadcast_requests
-- Prevents empty or incomplete broadcast requests and creator portfolio publications at the DB layer.

CREATE OR REPLACE FUNCTION public.enforce_broadcast_request_required_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  st TEXT := UPPER(BTRIM(COALESCE(NEW.status, '')));
  clean_budget_str TEXT;
  budget_num NUMERIC;
BEGIN
  -- Exempt internal profile, chat, and review auxiliary records stored in broadcast_requests
  IF st IN ('SYSTEM_USER_PROFILE', 'CERTIFIED_REVIEW', 'SYSTEM_CHAT', 'CHAT_MESSAGE')
     OR COALESCE(NEW.id, '') LIKE 'USER-PROFILE-%'
     OR COALESCE(NEW.id, '') LIKE 'REVIEW-%' THEN
    RETURN NEW;
  END IF;

  -- Common required technical fields for both Portfolio Works and Client Broadcast Requests
  IF NULLIF(BTRIM(COALESCE(NEW.title, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (titolo obbligatorio).' USING ERRCODE = '23514';
  END IF;

  IF NULLIF(BTRIM(COALESCE(NEW.material, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (materiale obbligatorio).' USING ERRCODE = '23514';
  END IF;

  IF NULLIF(BTRIM(COALESCE(NEW.dimensions, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (dimensioni obbligatorie).' USING ERRCODE = '23514';
  END IF;

  IF NULLIF(BTRIM(COALESCE(NEW.color, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (colore obbligatorio).' USING ERRCODE = '23514';
  END IF;

  IF NULLIF(BTRIM(COALESCE(NEW.infill, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (riempimento obbligatorio).' USING ERRCODE = '23514';
  END IF;

  IF NULLIF(BTRIM(COALESCE(NEW.quantity, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Compila prima questo campo (quantità obbligatoria).' USING ERRCODE = '23514';
  END IF;

  -- Budget / price must parse to > 0 EUR (supports e.g. '€ 1.250,00' or '1250.00')
  clean_budget_str := REGEXP_REPLACE(COALESCE(NEW.budget, ''), '[^0-9.,]', '', 'g');
  IF POSITION(',' IN clean_budget_str) > 0 THEN
    clean_budget_str := REPLACE(REPLACE(clean_budget_str, '.', ''), ',', '.');
  END IF;

  IF clean_budget_str = '' THEN
    RAISE EXCEPTION 'Compila prima questo campo (budget/prezzo obbligatorio).' USING ERRCODE = '23514';
  END IF;

  BEGIN
    budget_num := clean_budget_str::numeric;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Compila prima questo campo (formato budget/prezzo non valido).' USING ERRCODE = '23514';
  END;

  IF budget_num IS NULL OR budget_num <= 0 THEN
    RAISE EXCEPTION 'Compila prima questo campo (budget/prezzo deve essere maggiore di zero).' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_broadcast_requests_require_fields ON public.broadcast_requests;
CREATE TRIGGER trg_broadcast_requests_require_fields
  BEFORE INSERT OR UPDATE ON public.broadcast_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_broadcast_request_required_fields();
