-- ══════════════════════════════════════════════════════════════════════════════
-- ZASHM · READ-ONLY LAUNCH VERIFICATION (single result set)
--
-- Paste this whole file into Supabase → SQL Editor → Run.
-- Every statement is a SELECT. It changes nothing, writes nothing and exposes
-- no secrets or customer rows (only counts and catalog metadata).
--
-- Output: one table. Send me the whole table (text or screenshot).
-- Every ordinary row should read PASS. INFO rows are context, not failures.
-- ══════════════════════════════════════════════════════════════════════════════

WITH checks (n, check_name, verdict, detail) AS (
  VALUES
  -- ── Row Level Security ────────────────────────────────────────────────────
  (1, 'rls.public.products',
   CASE WHEN to_regclass('public.products') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.products')) THEN 'PASS'
        ELSE 'FAIL' END,
   'products base table must have RLS enabled (browser reads only products_public)'),

  (2, 'rls.public.users',
   CASE WHEN to_regclass('public.users') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.users')) THEN 'PASS'
        ELSE 'FAIL' END,
   'users must have RLS enabled'),

  (3, 'rls.public.orders',
   CASE WHEN to_regclass('public.orders') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.orders')) THEN 'PASS'
        ELSE 'FAIL' END,
   'orders must have RLS enabled'),

  (4, 'rls.public.coupons',
   CASE WHEN to_regclass('public.coupons') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.coupons')) THEN 'PASS'
        ELSE 'FAIL' END,
   'coupons must have RLS enabled'),

  (5, 'rls.public.product_reviews',
   CASE WHEN to_regclass('public.product_reviews') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.product_reviews')) THEN 'PASS'
        ELSE 'FAIL' END,
   'product_reviews must have RLS enabled'),

  (6, 'rls.public.zshm_rate_limits',
   CASE WHEN to_regclass('public.zshm_rate_limits') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.zshm_rate_limits')) THEN 'PASS'
        ELSE 'FAIL' END,
   'shared rate-limit table must have RLS enabled'),

  (7, 'rls.public.zshm_deploy_flags',
   CASE WHEN to_regclass('public.zshm_deploy_flags') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.zshm_deploy_flags')) THEN 'PASS'
        ELSE 'FAIL' END,
   'deploy flags table must have RLS enabled'),

  (8, 'rls.storage.objects',
   CASE WHEN to_regclass('storage.objects') IS NULL THEN 'MISSING'
        WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('storage.objects')) THEN 'PASS'
        ELSE 'FAIL' END,
   'storage.objects must have RLS enabled (Supabase default)'),

  -- ── Browser grants on sensitive tables ────────────────────────────────────
  (9, 'grants.users.browser_denied',
   CASE WHEN to_regclass('public.users') IS NULL THEN 'MISSING'
        WHEN (
          (SELECT count(*) FROM (
             SELECT has_table_privilege(r, 'public.users', p) AS bad
               FROM unnest(ARRAY['anon','authenticated']) AS r
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
           ) s WHERE bad)
          + (SELECT count(*) FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'users'
                AND grantee IN ('anon','authenticated') AND privilege_type = 'SELECT')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'anon/authenticated must have no table or column privilege on users'),

  (10, 'grants.orders.browser_denied',
   CASE WHEN to_regclass('public.orders') IS NULL THEN 'MISSING'
        WHEN (
          (SELECT count(*) FROM (
             SELECT has_table_privilege(r, 'public.orders', p) AS bad
               FROM unnest(ARRAY['anon','authenticated']) AS r
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
           ) s WHERE bad)
          + (SELECT count(*) FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'orders'
                AND grantee IN ('anon','authenticated') AND privilege_type = 'SELECT')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'anon/authenticated must have no table or column privilege on orders'),

  (11, 'grants.coupons.browser_denied',
   CASE WHEN to_regclass('public.coupons') IS NULL THEN 'MISSING'
        WHEN (
          (SELECT count(*) FROM (
             SELECT has_table_privilege(r, 'public.coupons', p) AS bad
               FROM unnest(ARRAY['anon','authenticated']) AS r
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
           ) s WHERE bad)
          + (SELECT count(*) FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'coupons'
                AND grantee IN ('anon','authenticated') AND privilege_type = 'SELECT')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'anon/authenticated must have no table or column privilege on coupons'),

  (12, 'grants.product_reviews.browser_denied',
   CASE WHEN to_regclass('public.product_reviews') IS NULL THEN 'MISSING'
        WHEN (
          (SELECT count(*) FROM (
             SELECT has_table_privilege(r, 'public.product_reviews', p) AS bad
               FROM unnest(ARRAY['anon','authenticated']) AS r
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
           ) s WHERE bad)
          + (SELECT count(*) FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'product_reviews'
                AND grantee IN ('anon','authenticated') AND privilege_type = 'SELECT')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'product_reviews is service-role only; the browser must not read it'),

  (13, 'grants.products.base_hidden',
   CASE WHEN to_regclass('public.products') IS NULL THEN 'MISSING'
        WHEN (
          (SELECT count(*) FROM (
             SELECT has_table_privilege(r, 'public.products', p) AS bad
               FROM unnest(ARRAY['anon','authenticated']) AS r
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
           ) s WHERE bad)
          + (SELECT count(*) FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'products'
                AND grantee IN ('anon','authenticated') AND privilege_type = 'SELECT')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'browser must read the products_public view, never the base products table'),

  (14, 'grants.products_public.readable',
   CASE WHEN to_regclass('public.products_public') IS NULL THEN 'MISSING'
        WHEN has_table_privilege('anon', 'public.products_public', 'SELECT')
         AND has_table_privilege('authenticated', 'public.products_public', 'SELECT') THEN 'PASS'
        ELSE 'FAIL' END,
   'anon + authenticated need SELECT on products_public'),

  -- ── View shape ────────────────────────────────────────────────────────────
  (15, 'view.products_public.active_only',
   CASE WHEN to_regclass('public.products_public') IS NULL THEN 'MISSING'
        WHEN pg_get_viewdef(to_regclass('public.products_public'), true) ILIKE '%active%IS TRUE%'
          OR pg_get_viewdef(to_regclass('public.products_public'), true) ILIKE '%"active"%'
        THEN 'PASS' ELSE 'CHECK' END,
   'view should filter WHERE active IS TRUE; CHECK means inspect the definition'),

  (16, 'view.products_public.no_reserved_stock',
   CASE WHEN to_regclass('public.products_public') IS NULL THEN 'MISSING'
        WHEN pg_get_viewdef(to_regclass('public.products_public'), true) ILIKE '%reservedStock%'
        THEN 'FAIL' ELSE 'PASS' END,
   'reservedStock must not be exposed in products_public'),

  -- ── Storage ───────────────────────────────────────────────────────────────
  (17, 'bucket.products.exists',
   CASE WHEN (SELECT count(*) FROM storage.buckets WHERE id = 'products') = 1 THEN 'PASS'
        ELSE 'FAIL' END,
   'the products bucket must exist'),

  (18, 'bucket.products.public',
   CASE WHEN (SELECT public FROM storage.buckets WHERE id = 'products') IS TRUE THEN 'PASS'
        ELSE 'FAIL' END,
   'products bucket is public on purpose: product + review image URLs are public'),

  (19, 'storage.no_broad_public_listing',
   CASE WHEN (
          SELECT count(*) FROM pg_policies
           WHERE schemaname = 'storage' AND tablename = 'objects'
             AND cmd = 'SELECT'
             AND qual IS NULL
             AND (roles::text ~* 'public|anon')
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'no storage SELECT policy may grant anon a blanket listing (qual IS NULL)'),

  -- ── Functions (order/coupon/rate-limit) ───────────────────────────────────
  (20, 'funcs.required_present',
   CASE WHEN (
          SELECT count(*) FROM (
            VALUES ('atomic_place_order'), ('atomic_adjust_stock'),
                   ('atomic_set_order_status'), ('atomic_delete_order'), ('atomic_edit_order'),
                   ('zshm_adjust_coupon_usage'), ('zshm_rate_limit')
          ) AS r(fname)
           WHERE NOT EXISTS (
             SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname = r.fname
           )
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'all atomic order/lifecycle/coupon/rate-limit functions must exist'),

  (21, 'funcs.search_path_set',
   CASE WHEN (
          SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname IN ('atomic_place_order','atomic_adjust_stock','atomic_set_order_status',
                               'atomic_delete_order','atomic_edit_order','zshm_adjust_coupon_usage',
                               'zshm_rate_limit')
             AND (p.proconfig IS NULL
                  OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'each of those functions must pin search_path'),

  (22, 'funcs.no_browser_execute',
   CASE WHEN (
          SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname IN ('atomic_place_order','atomic_adjust_stock','atomic_set_order_status',
                               'atomic_delete_order','atomic_edit_order','zshm_adjust_coupon_usage',
                               'zshm_rate_limit')
             AND (has_function_privilege('anon', p.oid, 'EXECUTE')
                  OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
        ) = 0 THEN 'PASS' ELSE 'FAIL' END,
   'anon/authenticated must not EXECUTE privileged functions'),

  -- ── Triggers ──────────────────────────────────────────────────────────────
  (23, 'trigger.protect_last_admin',
   CASE WHEN EXISTS (
          SELECT 1 FROM pg_trigger
           WHERE NOT tgisinternal AND tgname = 'zshm_protect_last_admin' AND tgenabled = 'O'
        ) THEN 'PASS' ELSE 'FAIL' END,
   'last-admin protection trigger must exist and be enabled'),

  (24, 'trigger.guard_coupon_delete',
   CASE WHEN EXISTS (
          SELECT 1 FROM pg_trigger
           WHERE NOT tgisinternal AND tgname = 'zshm_guard_coupon_delete' AND tgenabled = 'O'
        ) THEN 'PASS' ELSE 'FAIL' END,
   'coupon-delete guard trigger must exist and be enabled'),

  -- ── Columns the deployed API depends on ───────────────────────────────────
  (25, 'column.users.session_version',
   CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'session_version'
        ) THEN 'PASS' ELSE 'FAIL' END,
   'session revocation depends on users.session_version'),

  (26, 'column.product_reviews.photoPath',
   CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'product_reviews'
             AND column_name = 'photoPath'
        ) THEN 'PASS' ELSE 'FAIL' END,
   'review photo cleanup depends on product_reviews."photoPath"'),

  -- ── Data invariants (counts only, no PII) ─────────────────────────────────
  (27, 'data.reserved_stock_zero',
   CASE WHEN to_regclass('public.products') IS NULL THEN 'MISSING'
        WHEN (SELECT count(*) FROM public.products
               WHERE "reservedStock" IS NOT NULL AND "reservedStock" <> 0) = 0 THEN 'PASS'
        ELSE 'FAIL' END,
   'reservedStock must stay zero/empty for every product'),

  (28, 'data.admins_present',
   CASE WHEN to_regclass('public.users') IS NULL THEN 'MISSING'
        WHEN (SELECT count(*) FROM public.users WHERE role = 'admin') >= 1 THEN 'PASS'
        ELSE 'FAIL' END,
   'at least one admin account must remain'),

  -- ── Context (INFO, not a pass/fail gate) ──────────────────────────────────
  (90, 'info.products',
   'INFO',
   CASE WHEN to_regclass('public.products') IS NULL THEN 'products table missing'
        ELSE 'active=' || (SELECT count(*)::text FROM public.products WHERE active IS TRUE)
          || ' total=' || (SELECT count(*)::text FROM public.products) END),

  (91, 'info.orders',
   'INFO',
   CASE WHEN to_regclass('public.orders') IS NULL THEN 'orders table missing'
        ELSE 'total=' || (SELECT count(*)::text FROM public.orders)
          || ' cancelled=' || (SELECT count(*)::text FROM public.orders
                                 WHERE lower(COALESCE(status,'')) = 'cancelled') END),

  (92, 'info.coupons',
   'INFO',
   CASE WHEN to_regclass('public.coupons') IS NULL THEN 'coupons table missing'
        ELSE 'total=' || (SELECT count(*)::text FROM public.coupons)
          || ' active=' || (SELECT count(*)::text FROM public.coupons WHERE active IS TRUE) END),

  (93, 'info.bucket_limits',
   'INFO',
   COALESCE((SELECT 'file_size_limit=' || COALESCE(file_size_limit::text, 'null')
                    || ' mime=' || COALESCE(allowed_mime_types::text, 'null')
               FROM storage.buckets WHERE id = 'products'), 'bucket missing'))
)
SELECT n, check_name, verdict, detail
  FROM (
        SELECT n, check_name, verdict, detail FROM checks
        UNION ALL
        SELECT 999, 'OVERALL',
               CASE WHEN count(*) FILTER (WHERE verdict IN ('FAIL','MISSING')) = 0
                    THEN 'PASS' ELSE 'FAIL' END,
               count(*) FILTER (WHERE verdict IN ('FAIL','MISSING'))::text || ' failing check(s)'
          FROM checks
       ) out
 ORDER BY n;
