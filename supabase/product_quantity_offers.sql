-- ══════════════════════════════════════════════════════════════════════════════
-- ZASHM · PRODUCT QUANTITY OFFERS (owner-defined "buy more, save more" tiers)
--
-- WHY
--   The owner wants a professional bundle ladder under each product: e.g. buy 2
--   and save 10%, buy 3 and save 15% + a perk. The storefront renders the tiers
--   and the server reprices every order line from this column, so a client can
--   never invent a discount.
--
-- WHAT
--   1. Adds `public.products."quantityOffers" jsonb NOT NULL DEFAULT '[]'`.
--      Shape: [ { "minQty": 2, "percent": 10, "label": "Most popular",
--                 "perks": ["Free shipping", "Gift wrap"] } ]
--      Rules (mirrored in src/lib/quantityOffers.mjs and
--      api/_quantity-offers.js): at most 4 tiers, 2..50 pieces, 1..90% off,
--      unique minQty. An empty array means "no offer".
--   2. Re-creates `public.products_public` with `"quantityOffers"` added to the
--      explicit public allow-list, so the storefront can read the ladder.
--
-- SAFETY
--   * Idempotent: safe to re-run.
--   * Additive only: no existing row, column, policy or grant is removed. The
--     default backfills every existing product with `[]`.
--   * The view is rebuilt from the SAME allow-list as
--     supabase/products_public_view.sql plus every later column; `reservedStock`
--     stays hidden and the fail-closed guards below abort if it ever leaks.
--   * Apply order: run AFTER supabase/products_public_view.sql and
--     supabase/product_size_ranges.sql. The frontend/API degrade gracefully
--     (save the rest, warn `column-missing`) until this file is applied.
--
-- ROLLBACK: see the commented block at the end. Rolling back drops the column,
--   which permanently deletes every owner-entered tier. Take a backup first.
-- ══════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. The column ───────────────────────────────────────────────────────────
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "quantityOffers" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Only an array is a valid payload. `null` / objects / scalars are rejected so
-- a bad write can never reach the storefront.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.products'::regclass
       AND conname = 'products_quantityOffers_array_chk'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT "products_quantityOffers_array_chk"
      CHECK (jsonb_typeof("quantityOffers") = 'array');
  END IF;
END $$;

COMMENT ON COLUMN public.products."quantityOffers" IS
  'Owner-defined buy-more-save-more tiers: [{"minQty":2,"percent":10,"label":"Most popular","perks":["Free shipping"]}]';

-- ── 2. Re-create the public view with the extended allow-list ───────────────
DROP VIEW IF EXISTS public.products_public;

DO $$
DECLARE
  v_allow   text[] := ARRAY[
    'id', 'name', 'category', 'price', 'salePrice', 'description',
    'stock', 'variantStock', 'sku', 'label',
    'colors', 'sizes', 'images', 'image', 'sizeGuide', 'sizeRanges',
    'quantityOffers', 'rating', 'reviews'
  ];
  v_cols    text;
  v_hidden  text;
BEGIN
  IF 'reservedStock' = ANY (v_allow) THEN
    RAISE EXCEPTION 'products_public allow-list must not contain reservedStock';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'products'
       AND column_name = 'active'
  ) THEN
    RAISE EXCEPTION 'public.products.active is required for the products_public filter';
  END IF;

  SELECT string_agg(format('%I', column_name), ', ' ORDER BY ordinal_position)
    INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'products'
     AND column_name = ANY (v_allow);

  IF v_cols IS NULL THEN
    RAISE EXCEPTION 'public.products has none of the allow-listed public columns';
  END IF;

  SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
    INTO v_hidden
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'products'
     AND NOT (column_name = ANY (v_allow));
  IF v_hidden IS NOT NULL THEN
    RAISE NOTICE 'products_public does not expose these columns (review if intentional): %', v_hidden;
  END IF;

  EXECUTE format(
    'CREATE VIEW public.products_public WITH (security_invoker = false, security_barrier = true) '
    'AS SELECT %s FROM public.products WHERE active IS TRUE',
    v_cols
  );
END $$;

-- Keep the existing owner when the role cannot be changed (SQL Editor default).
DO $$
BEGIN
  EXECUTE 'ALTER VIEW public.products_public OWNER TO postgres';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Could not change view owner; keeping the current owner';
END $$;

-- ── 3. Grants: SELECT on the view only, for browser roles ───────────────────
REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.products_public TO anon, authenticated;

-- ── 4. Fail-closed verification ─────────────────────────────────────────────
DO $$
DECLARE
  v_allow text[] := ARRAY[
    'id', 'name', 'category', 'price', 'salePrice', 'description',
    'stock', 'variantStock', 'sku', 'label',
    'colors', 'sizes', 'images', 'image', 'sizeGuide', 'sizeRanges',
    'quantityOffers', 'rating', 'reviews'
  ];
  v_bad text;
BEGIN
  SELECT string_agg(column_name, ', ') INTO v_bad
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'products_public'
     AND NOT (column_name = ANY (v_allow));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'products_public exposes non-allow-listed columns: %', v_bad;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'products_public'
       AND column_name = 'quantityOffers'
  ) THEN
    RAISE EXCEPTION 'products_public is missing quantityOffers';
  END IF;

  IF NOT has_table_privilege('anon', 'public.products_public', 'SELECT') THEN
    RAISE EXCEPTION 'anon cannot SELECT products_public after the migration';
  END IF;
END $$;

-- PostgREST caches the schema; reload so the new column is visible at once.
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ══════════════════════════════════════════════════════════════════════════════
-- POST-APPLY VERIFICATION (read-only; run after applying)
-- ══════════════════════════════════════════════════════════════════════════════
-- SELECT column_name, data_type, column_default
--   FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'products'
--    AND column_name = 'quantityOffers';
--
-- SELECT column_name FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'products_public'
--  ORDER BY ordinal_position;   -- must include quantityOffers, never reservedStock
--
-- SELECT count(*) FILTER (WHERE "quantityOffers" = '[]'::jsonb) AS unconfigured,
--        count(*) FILTER (WHERE "quantityOffers" <> '[]'::jsonb) AS configured
--   FROM public.products;
--
-- -- Storefront read path (anon): must return 200 with a quantityOffers field.
-- SELECT id, "quantityOffers" FROM public.products_public LIMIT 5;

-- ══════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (destructive: permanently deletes every owner-entered tier)
-- ══════════════════════════════════════════════════════════════════════════════
-- BEGIN;
--   DROP VIEW IF EXISTS public.products_public;
--   -- Re-create the previous view WITHOUT quantityOffers:
--   DO $$
--   DECLARE
--     v_allow text[] := ARRAY[
--       'id', 'name', 'category', 'price', 'salePrice', 'description',
--       'stock', 'variantStock', 'sku', 'label',
--       'colors', 'sizes', 'images', 'image', 'sizeGuide', 'sizeRanges',
--       'rating', 'reviews'
--     ];
--     v_cols text;
--   BEGIN
--     SELECT string_agg(format('%I', column_name), ', ' ORDER BY ordinal_position)
--       INTO v_cols FROM information_schema.columns
--      WHERE table_schema = 'public' AND table_name = 'products'
--        AND column_name = ANY (v_allow);
--     EXECUTE format(
--       'CREATE VIEW public.products_public WITH (security_invoker = false, security_barrier = true) '
--       'AS SELECT %s FROM public.products WHERE active IS TRUE', v_cols);
--   END $$;
--   REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
--   GRANT SELECT ON public.products_public TO anon, authenticated;
--   ALTER TABLE public.products DROP CONSTRAINT IF EXISTS "products_quantityOffers_array_chk";
--   ALTER TABLE public.products DROP COLUMN IF EXISTS "quantityOffers";
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
