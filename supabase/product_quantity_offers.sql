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
--   * Plain SQL only — no DO blocks and no dollar quoting, so any runner
--     (SQL editor, psql, migration tool) can apply it statement by statement
--     without mis-splitting a nested statement.
--   * Additive only: no existing row, column, policy or grant is removed. The
--     default backfills every existing product with `[]`. The old constraint is
--     replaced by an identical one.
--   * The replacement view is built under a temporary name first and the old
--     view is dropped only afterwards, so a failure leaves the live view intact
--     (the whole file still runs as one transaction).
--   * `reservedStock` can never leak: the view selects an explicit list.
--   * Apply order: run AFTER supabase/products_public_view.sql,
--     supabase/product_reviews.sql and supabase/product_size_ranges.sql. The
--     frontend/API degrade gracefully (save the rest, warn `column-missing`)
--     until this file is applied.
--
-- ROLLBACK: see the commented block at the end. Rolling back drops the column,
--   which permanently deletes every owner-entered tier. Take a backup first.
-- ══════════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL search_path = public, pg_temp;

-- ── 1. The column ───────────────────────────────────────────────────────────
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "quantityOffers" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ── 2. Only an array is a valid payload ─────────────────────────────────────
-- `null` / objects / scalars are rejected so a bad write can never reach the
-- storefront. Drop + add is the idempotent plain-SQL form of "add if missing".
ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS "products_quantityOffers_array_chk";
ALTER TABLE public.products
  ADD CONSTRAINT "products_quantityOffers_array_chk"
  CHECK (jsonb_typeof("quantityOffers") = 'array');

COMMENT ON COLUMN public.products."quantityOffers" IS
  'Owner-defined buy-more-save-more tiers: [{"minQty":2,"percent":10,"label":"Most popular","perks":["Free shipping"]}]';

-- ── 3. Build the replacement view before touching the live one ──────────────
-- The explicit list is the allow-list: id, catalog display fields, stock,
-- the size windows, the new tiers, rating and reviews. `reservedStock`, cost
-- and any other internal column stay out by construction. If a listed column
-- is missing the CREATE fails loudly and the transaction keeps the old view.
DROP VIEW IF EXISTS public.products_public__new;
CREATE VIEW public.products_public__new
  WITH (security_invoker = false, security_barrier = true) AS
SELECT
  id, name, category, price, "salePrice", description,
  stock, "variantStock", sku, label,
  colors, sizes, images, image, "sizeGuide", "sizeRanges",
  "quantityOffers", rating, reviews
FROM public.products
WHERE active IS TRUE;

-- ── 4. Swap it in and restore the browser grants ────────────────────────────
DROP VIEW IF EXISTS public.products_public;
ALTER VIEW public.products_public__new RENAME TO products_public;

REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.products_public TO anon, authenticated;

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
--   SET LOCAL search_path = public, pg_temp;
--   DROP VIEW IF EXISTS public.products_public__old;
--   CREATE VIEW public.products_public__old
--     WITH (security_invoker = false, security_barrier = true) AS
--   SELECT
--     id, name, category, price, "salePrice", description,
--     stock, "variantStock", sku, label,
--     colors, sizes, images, image, "sizeGuide", "sizeRanges",
--     rating, reviews
--   FROM public.products
--   WHERE active IS TRUE;
--   DROP VIEW IF EXISTS public.products_public;
--   ALTER VIEW public.products_public__old RENAME TO products_public;
--   REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
--   GRANT SELECT ON public.products_public TO anon, authenticated;
--   ALTER TABLE public.products DROP CONSTRAINT IF EXISTS "products_quantityOffers_array_chk";
--   ALTER TABLE public.products DROP COLUMN IF EXISTS "quantityOffers";
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
