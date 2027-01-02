# ZASHM — تسليم معالجات جاهزية الإنتاج (محلي فقط)

**التاريخ:** 2026-11-01  
**الفرع:** `main`، الأساس `a0e78f4`، **كل تغييرات هذا التسليم غير مُنشورة وغير مُلتزمة (uncommitted)**.  
**المرجع:** `docs/production-readiness-audit-2026-11-01-ar.md` (خصوصًا §11) و`docs/security-production-checklist.md`.

---

## 0. نطاق هذا التسليم وحدوده

**ما تم:** تنفيذ كل الإصلاحات الآمنة التي يمكن إنجازها داخل المستودع، وإضافة اختبارات، وبناء الإنتاج، وتجهيز تعليمات دقيقة لكل ما يحتاج إنتاجًا.

**ما لم يتم ولن يُدّعى:**

- لم يُنفَّذ أي SQL على Production أو Preview.
- لم تُعدَّل أي بيانات إنتاج (لا مستخدمون، لا طلبات، لا منتجات، لا كوبونات).
- لم تُغيَّر أي متغيرات بيئة أو إعدادات في Vercel أو Supabase Dashboard.
- لم يحدث `commit` أو `push` أو `merge` أو نشر.
- لا يمكن اعتبار المشروع «Production-ready» بمجرد نجاح الاختبارات المحلية. الحكم بقي **Conditional Go** حتى تكتمل الفحوصات اليدوية في §5.

**قاعدة الأسرار:** لا يحتوي هذا الملف على أي سر أو توكن أو كلمة مرور أو بيانات عميل. كل القيم الحساسة تبقى في لوحات الإنتاج فقط.

---

## 1. ملخص الحالات

| الحالة | العدد | المعرّفات |
|---|---|---|
| **FIXED LOCALLY AND TESTED** | 20 | S-02, S-03, S-09, S-11, S-16, S-17, F-01, F-02, F-03, F-04, F-05, F-07, F-10, M-01, M-03, M-05, M-06, M-07, M-08, H-01 (+ L-01, L-02, L-04, L-05 المكافئة) |
| **PREPARED — REQUIRES MANUAL PRODUCTION ACTION** | 7 | S-10, S-12, S-13, H-02, H-03, H-04, M-04 |
| **BLOCKED** | 3 | F-13, O-12/L-10, والتحقق الإنتاجي لـ S-13/H-03 |
| **ACCEPTED RISK / NO CHANGE** | الباقي | S-01, S-04, S-05, S-06, S-07, S-08, S-14, S-15, S-18, S-19, S-20, O-01…O-11, O-13, O-14, F-06, F-08, F-09, F-11, F-12, M-02, L-03, L-06…L-09 |

> الأعداد أعلاه إرشادية لأن بعض المعرّفات مترابطة (F-01 = H-01، M-05 = F-02، إلخ). المصفوفة الكاملة المعتمدة هي §11 في تقرير المراجعة، ولا تعارض بينها وبين هذا الملف.

---

## 2. الملفات المتغيرة وماذا تغيّر

### 2.1 كود التطبيق

| الملف | التغيير | البند |
|---|---|---|
| `api/admin/products.js` | إضافة `GET /api/admin/products` محمي بـ`requirePerm('products.read')`، service role، صفوف كاملة، ترتيب `id desc`، rate limit، وأخطاء عامة لا تكشف DB. تسجيل المسار وتصدير `listProducts`. | H-01 / F-01 / F-10 / M-06 |
| `src/store.js` | إضافة `adminProducts` + `adminProductsLoading/LoadStatus/Error` + `refreshAdminProducts`، وتطبيع صفوف مشترك `normalizeProductRow`، وتحديث القوائم بعد كل عملية منتج. المتجر بقي على `products_public`. | H-01 |
| `src/pages/AdminApp.js` | `ProductsPanel` و`Dashboard` يقرآن `adminProducts`، إضافة `tags` إلى النموذج و`openEdit`، شارة `INACTIVE`، وحالات تحميل/خطأ/Retry. | H-01 / F-01 / F-10 / M-06 |
| `api/auth.js` | عند logout: قراءة الجلسة، ورفع `users.session_version` إن وُجد العمود (إبطال كل جلسات المستخدم)، ثم مسح الكوكيز. لا يفشل logout بسبب خطأ DB. | S-09 / M-01 |
| `api/_lib.js` | rate limiter محدود (`RATE_BUCKET_MAX=10000`) مع sweep وإخلاء الأقدم، مهلة Upstash 1.5s + `AbortSignal`، كشف خطأ كل أمر عبر `redisValue`، إصلاح TTL=-1، تحذير مُقيّد. توكنات تتبع اختيارية `v1.<exp>.<sig>` مع بقاء 32-hex القديمة صالحة. | S-10/S-11 / H-04 / M-03 |
| `src/pages/ShopPage.js` | شريط خطأ + Retry عند فشل تحميل المنتجات، وفرز «Best Seller» حسب `label` بدل `sales` غير الموجود. | F-02/F-03 / M-05 / L-01 |
| `src/pages/HomePage.js` | شريط خطأ + Retry. | F-02 / M-05 |
| `src/pages/TrackOrder.js` | توضيح أن التتبع يتطلب الرابط الآمن مع `tk`، وتغيير الـ placeholder. | F-04 / M-07 |
| `src/components/admin/ImageUploader.js` | `alt` لمعاينة الصور. | F-05 / L-02 |
| `src/lib/security.js` | `PERMISSIONS` و`hasPermission` كمصدر واحد مُصدَّر، مع `dashboard.read`. | F-07 / L-04 |
| `src/lib/auth.js` | يستورد `hasPermission` الموحّد بدل خريطة مكررة. | F-07 / L-04 |

### 2.2 SQL والإعداد والتوثيق والاختبارات

| الملف | التغيير | الحالة |
|---|---|---|
| `supabase/products_public_view.sql` | تسجيل `products_public_phase1_applied` بعد Phase 1؛ Phase 3 يرفض التنفيذ إذا غاب العرض/صلاحية anon/تطابق الصفوف/ظهور `reservedStock`؛ تنبيه عند وجود RLS SELECT policies. | **مُعدّ — لم يُنفَّذ على الإنتاج** |
| `supabase/verify_production_security.sql` | **جديد.** 14 استعلامًا للقراءة فقط (SELECT فقط) لفحص الملكية، تعريف العرض، الأعمدة، grants، RLS، counts، flags، session_version، Storage، الوظائف، والفهارس. | **جاهز — لم يُنفَّذ** |
| `.github/workflows/ci.yml` | **جديد.** PostgreSQL tools + `ZSHM_REQUIRE_SQL_TESTS=1` + `npm ci` + `npm test` + `npm run build`. | **جاهز — لا يعمل قبل commit/push** |
| `scripts/test-admin-products.mjs` | **جديد.** 18 اختبارًا للمسار الإداري. | ناجح |
| `scripts/test-sessions-admin.mjs` | اختبار إبطال الجلسة عند logout. | ناجح |
| `scripts/test-edge-transport.mjs` | اختبارات rate limiter (خطأ أمر، HTTP، AbortSignal، حدود). | ناجح |
| `scripts/test-final-hardening.mjs` | اختبارات توكن التتبع المنتهي + التوافق الخلفي. | ناجح |
| `.env.example` | توثيق `VITE_*` (و`REACT_APP_*` كبديل)، `UPSTASH_*`، `TRACKING_TOKEN_TTL_HOURS`، وفصل أسرار السيرفر. | مكتمل |
| `package.json` | إضافة `test-admin-products.mjs` إلى `npm test`. | مكتمل |
| `docs/security-production-checklist.md` | تحديث فجوة لوحة المنتجات، حراسة Phase 3، Upstash، إبطال الجلسة، Storage، CI، وعبارة «لم يُطبَّق شيء تلقائيًا». | مكتمل |
| `docs/production-readiness-audit-2026-11-01-ar.md` | إضافة §11 (مصفوفة كل المعرّفات) وتصحيح §5.1/§6. | مكتمل |

---

## 3. الاختبارات والنتائج (محلية)

| الأمر | النتيجة |
|---|---|
| `ZSHM_REQUIRE_SQL_TESTS=1 npm test` | **922 passed, 0 failed** — 10 مجموعات: 81 + 90 + 80 + 79 + 74 + 18 + 97 + 126 + 29 + 248 |
| `node scripts/test-admin-products.mjs` | **18 passed, 0 failed** |
| `node scripts/test-sessions-admin.mjs` | **74 passed, 0 failed** |
| `node scripts/test-edge-transport.mjs` | **97 passed, 0 failed** |
| `node scripts/test-final-hardening.mjs` | **126 passed, 0 failed** |
| `node scripts/test-sitemap.mjs` | **29 passed, 0 failed** |
| `node scripts/test-sql-concurrency.mjs` | **248 passed, 0 failed** — PostgreSQL 17 محلي مؤقت، لا اتصال بالإنتاج |
| اختبار متصفح محلي | **PASS** — المسارات العامة و404 عند 320 و390 و1440px، بلا أخطاء صفحات أو overflow |
| `npm run build` | **PASS** — Vite 7.3.7، 2555 module |

**خط الأساس قبل المعالجة:** 783 اختبارًا ناجحًا + build PASS. الزيادة 34 اختبارًا.

**ما لا تثبته هذه الاختبارات:** أي سلوك إنتاجي، أو سياسة RLS/تعريف عرض حقيقي، أو مسارات API حية على Preview/Production.

---

## 4. ما يجب فعله قبل النشر (يدوي)

### 4.1 Pre-flight قراءة فقط

نفّذ `supabase/verify_production_security.sql` كاملًا وسجّل المخرجات. لا تغيّر شيئًا. راجع خصوصًا:

- هل `products_public` موجود؟ ومن مالكه؟ وهل تعريفه يحتوي `active IS TRUE`؟
- هل توجد أي policy إضافية على `products` (ملكية/tenant) لا يطبّقها العرض؟
- هل `active IS TRUE` أكبر من صفر؟
- هل `anon` يقرأ العرض فقط، ولا يقرأ الجدول/الأعمدة؟
- هل `service_role` يحتفظ بـDML؟
- هل `users.session_version` موجود؟ (يحدد إن كان logout سيُبطل الجلسات)
- هل Storage bucket `products` مطابق (5MB + MIME)؟

### 4.2 ترتيب التنفيذ الإلزامي

1. **Pre-flight** أعلاه (قراءة فقط).
2. `supabase/atomic_place_order.sql` (REVISION 10 — رفض المقاس/اللون غير المعرّف، رفض الإعداد غير الصالح `invalid_product_config`، وإعادة حساب `stock` من التركيبات المعرفة فقط. وإن كان الإصدار السابق مطبَّقًا فيكفي التدرّج: `supabase/reject_undefined_variants.sql` ثم `supabase/declared_only_stock_recompute.sql` بالترتيب).
3. `supabase/atomic_order_lifecycle.sql`
4. `supabase/atomic_edit_order.sql` — بعد lifecycle لأنه يستخدم `atomic_adjust_stock` و`zshm_order_items()`/`zshm_order_lines()`/`zshm_adjust_coupon_usage()`. يضيف تعديل الطلب (بيانات العميل/المنتجات/الكوبون) داخل transaction واحد مع `timestamps.rev` وفرق مخزون صافٍ. **انشر الـAPI والواجهة الجديدة بعده** حتى يعمل زر تعديل الطلب.
5. `supabase/admin_protection.sql`
6. `supabase/security_hardening.sql`
7. **انشر كود الكوبونات الجديد** ثم `supabase/coupons_lockdown.sql` (SECTION 0 → 1 → 2).
8. `supabase/session_revocation.sql` (آمن قبل/بعد النشر؛ الطرفان يبدآن بـ0).
9. `supabase/storage_hardening.sql` — راجع الـ NOTICE.
10. `supabase/products_public_view.sql` — **Phase 1 فقط** (ينشئ العرض، يمنح SELECT، يسجّل `products_public_phase1_applied`، ويتخطى Phase 3).
11. **انشر الواجهة والـ API الجديد** (يشمل `GET /api/admin/products` و`PATCH /api/admin/orders` بوضع `action: 'edit'`). تأكد من Network أن المتجر يقرأ `products_public`.
12. نفّذ فحوصات §5 (API + الإدارة + المتجر).
13. أدخل علم النشر **فقط بعد نجاح §5**:

```sql
INSERT INTO public.zshm_deploy_flags (name, note)
VALUES ('products_public_frontend_live', 'new bundle deployed')
ON CONFLICT (name) DO NOTHING;
```

14. أعد تشغيل `supabase/products_public_view.sql` — **Phase 3**.
15. أعد فحوصات §5 كاملة، ثم راجع Vercel logs وSupabase logs لمدة 24 ساعة.
16. `supabase/stock_hardening_constraints.sql` — **الخطوة الأخيرة، اختيارية لكن موصى بها**: قيود `NOT NULL` و`CHECK` على الأعمدة الحقيقية `"reservedStock"` و`"variantStock"` (باقتباس صحيح) داخل transaction واحد مع `lock_timeout` وفشل مغلق إن وُجدت صفوف NULL/غير صالحة. لا يعدّل أي بيانات: يعرض التقرير في §0 ثم يوقف التنفيذ إن لزم. للتراجع نفّذ `supabase/stock_hardening_constraints_rollback.sql` كما هو. أعد الفحص الثاني (تشغيل الملف مرتين) آمن لأن كل قيد محمي بفحص كتالوج.

**ممنوع:** إنشاء العلم قبل خطوة 11، أو تشغيل Phase 3 قبل التحقق من الشبكة.

> **حالة الإنتاج (تحقق 2026-11-07):** المشروع `ptegprcbtfylqhbnbkih` كان يحتوي
> الخطوات 1، 2، 5، 6، 7 (`Phase 1` و`Phase 3`) و`coupons_lockdown` و`session_revocation`
> و`rate_limit_storage` و`stock_hardening_constraints` مطبّقة بالفعل. طُبّقت الخطوة 3
> (`supabase/atomic_edit_order.sql`) في 2026-11-07 بعد نسخ الحالة السابقة (الدالة لم تكن
> موجودة)، وتحقّق أنها `SECURITY INVOKER` مع `search_path` مثبّت، وأن `anon`/`authenticated`
> لا يملكان EXECUTE بينما `service_role` يملكه، وأن عدّد الصفوف لم يتغير (15 طلبًا، منتج
> واحد، مستخدمان، كوبون واحد). نُشر الكود `2598e32` على
> `zashm-2jtixyf86-zashm.vercel.app` ويعمل على https://za-shm.vercel.app.

### 4.3 إعدادات Vercel (لم تُنفَّذ)

- Project → Settings → Environment Variables، لكل من **Production** و**Preview**:
  - `UPSTASH_REDIS_REST_URL` و`UPSTASH_REDIS_REST_TOKEN` (اختياريان؛ عند غيابهما يستخدم الكود RPC قاعدة البيانات بعد تطبيق migration `supabase/rate_limit_storage.sql`).
  - `TRACKING_TOKEN_TTL_HOURS` (اختياري؛ الافتراضي للروابط الجديدة 720 ساعة/30 يومًا).
- تأكد أن `SUPABASE_SERVICE_ROLE_KEY` و`SESSION_SECRET` سيرفر فقط، ولا توجد نسخة `VITE_`/`REACT_APP_` منهما.
- أعد النشر بعد أي تغيير.
- طبّق migration الـRPC قبل الاعتماد على fallback قاعدة البيانات. ظهور `Shared rate limit unavailable` في logs يعني أن Upstash وRPC غير متاحين وأن الحماية تراجعت إلى عدادات لكل نسخة.

### 4.4 Supabase Dashboard (لم تُنفَّذ)

**Authentication:** إغلاق signups (أو مراجعة trigger)، تأكيد الإيميل، Site URL/Redirect allow-list، 12+ كلمة مرور، Leaked Password Protection. المالك أكّد 2026-11-27 إن Site URL والـ redirect الوحيد هما `https://zashm.za-shm.workers.dev` من غير wildcards أو Vercel أو Staging. قرار المالك 2026-11-27: **بدون MFA**؛ الحماية عبر حدود المعدلات الصارمة، جلسات HttpOnly + CSRF، قائمة Origin المسموحة، إلغاء الجلسة فورًا، أقل صلاحيات، وإخفاء بيانات العملاء عن `support`.

**Storage:** bucket `products` = public، 5MB، MIME (JPEG/PNG/WebP/GIF/AVIF). عند ظهور `MANUAL ACTION REQUIRED`: احذف سياسات `products` غير المحمية بالملكية فقط من Dashboard، **لا تغيّر ملكية `storage.objects` ولا تعطّل RLS**، ثم أعد تشغيل `storage_hardening.sql`.

---

## 5. التحقق الإنتاجي ومخرجات متوقعة (مرجع `security-production-checklist.md`)

نفّذ `supabase/verify_production_security.sql` وقارن:

| القسم | المتوقع بعد المرحلة المناسبة |
|---|---|
| 1. الملكية/النوع | `products_public` من نوع `v` (view)، مالكه `postgres` (أو دور موثوق ثابت)، `products` جدول. |
| 2. التعريف | يحتوي `WHERE (active IS TRUE)`؛ لا فلاتر إضافية مفقودة. |
| 3. الأعمدة | بالضبط: `id, name, category, price, salePrice, description, stock, variantStock, sku, label, colors, sizes, images, image, sizeGuide, rating, reviews` — **بدون** `reservedStock` أو `tags` أو `active`. (`rating`/`reviews` مجاميع المراجعات المعتمدة فقط، تعرضها كروت المنتجات.) |
| 4–6. الصلاحيات | بعد Phase 3: `anon/authenticated/PUBLIC` لا يقرأون `products` (جدولًا أو عمودًا)، و`anon` يقرأ `products_public`، و`service_role` يقرأ `products`. قبل Phase 3: `anon` قد يقرأ `products` (بالحزمة القديمة) — لا تعتبره فشلًا. |
| 7. RLS | `orders/users/coupons/zshm_deploy_flags/zshm_storage_policy_backup` = RLS مفعّل و0 policies (deny-all مقصود). لا تضف policies. |
| 8. العدّ | `active_products > 0`، و`total = active + inactive + null_active`، و`count(products_public) = active_products`. |
| 9. الأعلام | `products_public_phase1_applied` موجود بعد Phase 1؛ `products_public_frontend_live` **غير موجود** قبل النشر، وموجود فقط بعده. |
| 10. الجلسات | `users.session_version` موجود بعد `session_revocation.sql`. |
| 11. Storage | `products`: `public=true`، `file_size_limit=5242880`، MIME محددة. |
| 12. سياسات Storage | لا سياسات `products` غير محمية بالملكية؛ RLS مفعّل؛ الملكية دون تغيير. |
| 13. الوظائف | `search_path` مثبّت؛ `security definer` للوظائف المخصصة فقط. |
| 14. الفهارس | سجّل `idx_scan`؛ **لا تحذف أي index** قبل بيانات استخدام تمثيلية. |

**فحوصات API (بـ anon key من المتصفح/curl):**

- `GET /rest/v1/products_public` → 200، صفوف نشطة فقط، بلا `reservedStock`.
- `GET /rest/v1/products` → 401/403 **بعد Phase 3**.
- `GET /rest/v1/products?select=reservedStock` → 401/403 **بعد Phase 3**.
- `POST /api/orders` بمبالغ عميل مختلفة → السيرفر يتجاهلها ويعيد الحساب.

**فحوصات الإدارة (بعد النشر):**

- فتح Products: تظهر المنتجات المعطلة بشارة `INACTIVE`، وفتح منتج به `tags` والحفظ **لا يمسحها**.
- Dashboard → Inventory يشمل المنتجات غير النشطة عند دور لديه `products.read`.
- إنشاء/تعديل/حذف منتج يعمل؛ دور `support` لا يستطيع قراءة المنتجات الإدارية (403).
- تسجيل الخروج ثم إعادة استخدام الكوكي القديم → 401 (بعد تطبيق `session_revocation.sql`).

**فحوصات المتجر والجوال:**

- الرئيسية/`/shop`/صفحة منتج/صور/فلاتر/سلة/checkout/كوبون/طلب/رابط تتبع.
- عند قطع الشبكة أو 403: يظهر شريط خطأ + Retry لا «No Products Found».
- «Best Seller» يرتّب فعليًا.
- TrackOrder يوضّح الحاجة للرابط الآمن.
- 320/375/390/430 عرضًا، وConsole بلا أخطاء CSP/404 حرجة.
- المستخدمان الحاليان وأدوارهما دون تغيير.

---

## 6. SQL الجاهز وغير المُنفَّذ

كل الملفات التالية **مُعدّة للمراجعة اليدوية فقط**، ولم تُنفَّذ على أي بيئة:

- `supabase/atomic_place_order.sql` — REVISION 10.
- `supabase/reject_undefined_variants.sql` — Migration 1 من 2 (لم يُطبَّق): يضيف `public.zshm_sellable_stock()` ويستبدل `atomic_place_order` برفض المقاس/اللون غير المعرّف (`undefined_variant`) ورفض variantStock بلا sizes/colors معرفة (`invalid_product_config`) وكتابة `stock` من التركيبات المعرفة فقط. نفس نص الدوال حرفيًا في الملف المرجعي، و`scripts/test-undefined-variant.mjs` يقارنهما، و`[9]` في `scripts/test-sql-concurrency.mjs` يطبّق الملف على PostgreSQL حقيقي مؤقت. الفحص 0c هو جرد المنتجات القديمة (كانت صفر وقت المراجعة) — إن رجعت أي صفوف فتوقف وراجع القائمة قبل التطبيق. لا يحذف ولا يصفّر أي مخزون ولا يمسّ الطلبات القائمة.
- `supabase/declared_only_stock_recompute.sql` — Migration 2 من 2 (لم يُطبَّق، بعده مباشرة): يستبدل `atomic_adjust_stock` بنفس قاعدة إعادة الحساب حتى لا يتناقض الإلغاء/الاسترجاع مع الشراء. يفشل loudly إن لم يكن Migration 1 مطبَّقًا. لا يغيّر أي صف منتج عند التطبيق؛ الأرقام تتحرك فقط مع أول عملية دورة حياة حقيقية.
- `supabase/atomic_order_lifecycle.sql`
- `supabase/atomic_edit_order.sql` — تعديل الطلب من لوحة الإدارة (بيانات العميل/المنتجات/الكوبون) داخل transaction واحد: قفل الطلب أولًا، فحص `timestamps.rev`، فرق مخزون صافٍ (خصم صارم ثم استرجاع متسامح)، وإعادة التحقق من الكوبون ونقل عدّاد الاستخدام مرة واحدة. المنتجات قابلة للتعديل في `Pending`/`Confirmed` فقط، وبيانات العميل دائمًا. لا يغيّر حالة الطلب ولا يحذف شيئًا.
- `supabase/admin_protection.sql`
- `supabase/security_hardening.sql`
- `supabase/coupons_lockdown.sql`
- `supabase/session_revocation.sql`
- `supabase/storage_hardening.sql`
- `supabase/products_public_view.sql` (Phase 1 ثم Phase 3)
- `supabase/remove_legacy_products_read_policy.sql` — تنظيف بعد Phase 3 فقط: يحذف سياسة `public_read_products` القديمة (`PERMISSIVE SELECT` لـ anon/authenticated بـ `USING true`) من الجدول الأساسي `products`. كانت عديمة الأثر بعد سحب الـ grants، لكنها كشف ضمني لو رُجّع منح `SELECT`. **مطبَّق على الإنتاج في 2026-11-20** بموافقة المالك؛ التحقق: `legacy_policy_rows=0`، anon/auth لا يقرآن `products`، anon يقرأ `products_public`، وservice_role يقرأ `products`. الملف idempotent ويفشل مغلقًا إن وُجد منح متصفح للجدول الأساسي؛ التراجع موثّق بداخله ولا يُستخدم إلا مع إلغاء Phase 3.
- `supabase/product_reviews.sql` — تقييمات المنتجات: ينشئ `public.product_reviews` (service-role فقط)، وtrigger يحدّث `products.rating`/`products.reviews` من المراجعات المعتمدة فقط، ويعيد إنشاء `products_public` بنفس قائمة السماح مع `rating`/`reviews` في آخر الأعمدة. **مطبَّق على الإنتاج في 2026-11-07 ومنشور مع commit `6b7f339`** بعد التحقق بالـ anon key أن `rating`/`reviews` ظاهرة و`reservedStock` مخفي وأن الجدول service-role فقط. لو أُعيد تشغيل Phase 1 من `products_public_view.sql` لاحقًا فيجب إعادة تطبيقه. التقييمات الجديدة تبدأ `pending` ولا تظهر للعملاء قبل الموافقة من لوحة الإدارة.
- `supabase/product_size_ranges.sql` — نوافذ المقاسات **مطبَّق على الإنتاج في 2026-11-13**: يضيف `public.products."sizeRanges" jsonb NOT NULL DEFAULT '{}'` (لكل مقاس: min/max وزن و min/max طول) ويعيد إنشاء `products_public` بقائمة السماح نفسها مع `sizeRanges`. أداة «اعرف مقاسك» في المتجر تقرأ هذه النوافذ؛ قبل التطبيق كانت تعمل على جدول المقاسات القياسي فقط، وكان حفظ المنتج من الإدارة يُرجع `warnings.sizeRanges = 'column-missing'` بدل الادعاء بأن النوافذ حُفظت. **تم التحقق بعد التطبيق**: العمود `jsonb NOT NULL DEFAULT '{}'`، والقيد `products_sizeRanges_object_chk` موجود، وكل المنتجات الحالية عُبّئت بـ `{}`، و`products_public` تُظهر `sizeRanges` وتخفي `reservedStock`، و`anon` يقرأ العرض ولا يقرأ الجدول الأساسي، وقراءة PostgREST تعمل بعد إعادة تحميل الـ schema cache. النسخة الاحتياطية قبل التطبيق في `backups/2026-11-13T11-07-36Z-size-ranges-pre-apply/`. **يُطبَّق بعد `products_public_view.sql` و`product_reviews.sql`**؛ الملفان الآخران يبنيان العرض من تقاطع قائمة السماح مع الأعمدة الموجودة، لذا إعادة تشغيلهما بعد هذا الملف لا تحذف `sizeRanges`. الملف idempotent (اسم القيد بين علامات اقتباس + `IF NOT EXISTS`) ويفشل مغلقًا إن دخل `reservedStock` قائمة السماح. التراجع يحذف العمود ويفقد كل النوافذ المُدخلة نهائيًا — خُذ نسخة احتياطية أولًا.
- `supabase/product_review_photos.sql` — صورة اختيارية مع تعليق العميل: يضيف `public.product_reviews."photoPath" text` (مسار قصير فقط، والبايتات في bucket `products` تحت `reviews/<productId>/`) مع قيد `product_reviews_photo_path_len` يرفض المسارات المطلقة أو التي تحتوي `..`. **مطبَّق على الإنتاج في 2026-11-16** عبر `supabase db query --linked --file supabase/product_review_photos.sql` بعد `product_reviews.sql`؛ تم التحقق بعده أن قراءة service-role للأعمدة `id,"photoPath"` تُرجع الصفوف الحالية بـ`photoPath: null`، وأن القيد موجود بالتعريف المتوقع (NULL أو 10–300 حرفًا، بلا `/` بادئة وبلا `..`). الملف idempotent (`ADD COLUMN IF NOT EXISTS` + قيد محمي) ولا يعدّل أي صف موجود. الكود آمن لو غاب العمود: `/api/reviews` يفحصه ويُرجع `photosEnabled:false` فلا تظهر خانة الصورة، وأي إرسال بصورة يُحفظ التعليق بدونها (`photoSaved:false`)؛ والنتيجة السلبية تُعاد قراءتها بعد 60 ثانية كي تلتقط النسخة الساخنة الترحيل المتأخر، ولا تُحفظ أخطاء الفحص العابرة. التراجع يحذف العمود ويفقد المسارات فقط، وملفات الصور تبقى في الـbucket ويمكن حذفها يدويًا.
- `supabase/rate_limit_storage.sql` (shared rate-limit fallback)
- `supabase/stock_hardening_constraints.sql` — قيود NOT NULL/CHECK (لم يُطبَّق): يصحّح أسماء الأعمدة الحساسة لحالة الأحرف (`"reservedStock"` و`"variantStock"`) داخل transaction واحد مع `lock_timeout = 5s`، ويفشل مغلقًا قبل إضافة أي قيد إن وُجدت قيم NULL أو سالبة أو مفاتيح variantStock غير صالحة، ولا يحذف/يصفّر أي مخزون. كل قيد يُضاف مرة واحدة فقط (فحص `pg_constraint`) لذا إعادة التشغيل آمنة. التراجع: `supabase/stock_hardening_constraints_rollback.sql` (قابل للتنفيذ كما هو).
- `supabase/stock_hardening_constraints_rollback.sql` (rollback للقيود فقط؛ لا يمسّ البيانات)
- `supabase/verify_production_security.sql` (قراءة فقط)

**العلم الوحيد الذي يُدخَل يدويًا بعد النشر:**

```sql
INSERT INTO public.zshm_deploy_flags (name, note)
VALUES ('products_public_frontend_live', 'new bundle deployed')
ON CONFLICT (name) DO NOTHING;
```

**لا تُنفّذ:** أي `GRANT` على `products` لـ`anon/authenticated`، أو أي `ALTER TABLE ... OWNER`، أو تعطيل RLS، أو `DROP INDEX`.

---

## 7. التراجع (Rollback)

| ما تراجع عنه | الخطوة | ملاحظة |
|---|---|---|
| الواجهة | Vercel → Deployments → Promote الحزمة السابقة | الأفضل: أعد نشر الحزمة الجديدة بدل الرجوع القديمة. |
| Phase 3 | لا تراجع تلقائي | إن رجعت لحزمة قديمة تقرأ `products`، أعد `GRANT SELECT ON public.products TO anon, authenticated` **مؤقتًا للطوارئ فقط** (يعيد كشف `reservedStock`)، ثم أصلح فورًا وأعد Phase 3. |
| `products_public` | لا تحذفه أثناء وجود الحزمة الجديدة | Phase 1 إضافي وآمن. |
| `session_revocation.sql` | لا تحذف `users.session_version` | الكود يعمل بدونه، لكن الحذف يلغي إبطال الجلسات. |
| Storage | `SELECT public.zshm_restore_storage_policies();` من دور يدير `storage.objects` | لا تغيّر الملكية ولا تعطّل RLS. |
| Upstash | إزالة المتغيرين وإعادة النشر | يعود fallback لكل نسخة، وليس تعطيلًا كاملًا. |
| توكن التتبع | إزالة `TRACKING_TOKEN_TTL_HOURS` | الروابط الجديدة تعود إلى مهلة 720 ساعة؛ الروابط القديمة تبقى صالحة. تدوير `SESSION_SECRET` يُبطل كل الروابط. |

---

## 8. ما بقي محجوبًا أو يحتاج قرارًا

1. **F-13:** اختبار المتصفح المحلي للمسارات الأساسية والمقاسات تم؛ ما زال يلزم Preview أو staging لفحص Console/Network/CSP وE2E.
2. **S-13 / H-03:** إثبات أن العرض لا يتجاوز RLS الحقيقي يحتاج `pg_policies` من الإنتاج.
3. **SEC-24 / O-12 / L-10:** `reservedStock` مستبعد من حساب التوفر في الكود وRevision 8 من migration الطلبات؛ Production state غير متحقق. أبقِ العمود دون كاتب أو lifecycle.
4. **O-11 / M-02:** المعالجات المحلية تستعيد مخزون كل المنتجات الموجودة وتتجاوز المفقود مع تحذير؛ يلزم التحقق من تطبيق migration Revision 3 على Production.
5. **S-01 / S-05:** `security_invoker=false` وRLS deny-all قرارات مقصودة؛ لا تُغيَّر.
6. **S-12 / M-04:** إعدادات Supabase Auth يدوية بالكامل.
7. **الفهارس:** لا حذف قبل `pg_stat_user_indexes`.
8. **CI:** الملف جاهز لكنه لا يعمل حتى `commit`/`push`، ولم يُنفَّذا.

---

## 9. معايير تحويل الحكم إلى Go

- [ ] `npm test` = 0 failed و`npm run build` PASS (آخر تحقق محلي موثق: 968/968 + PASS).
- [ ] Pre-flight و`verify_production_security.sql` مطابقان للمتوقع في §5.
- [ ] كل ملفات SQL طُبّقت بالترتيب، وPhase 3 نُفّذ بعد النشر والتحقق الشبكي فقط.
- [ ] `anon` لا يقرأ `products` ولا `reservedStock`، ويقرأ `products_public` فقط.
- [ ] لوحة المنتجات تُظهر غير النشط، و`tags` لا تُمسح عند الحفظ.
- [ ] سيناريو شراء كامل + إلغاء طلب + استعادة مخزون + تتبع + إدارة منتجات ناجح.
- [ ] لا أخطاء Console/CSP حرجة على Preview/Production، والجوال سليم.
- [ ] المستخدمان الحاليان وأدوارهما دون تغيير.
- [ ] أي بند «Accepted Risk» موثّق ومقبول صراحةً من صاحب المنتج.

عندها فقط يمكن تغيير الحكم من **Conditional Go** إلى **Go**.

---

## 10. 追加更新 (2026-11-01 follow-up pass)

- Floating buttons remain fixed on the storefront at z-index 30000 with
  safe-area offsets. WhatsApp stays visible; scroll-to-top appears after
  scrolling beyond 300px and hides near the top.
- `/sitemap.xml` is dynamically generated from the public `products_public`
  view using anon credentials; `/` and `/shop` remain included. Verify the
  route after deployment and ensure `PUBLIC_BASE_URL` matches the approved
  canonical origin. Empty checkout exposes its empty-state message as an H1.
- `pageUrl('track')` preserves `track` and `tk` query params.
- `updateCartQty` returns `{ success, error }`; callers toast stock limits.
- Product image cursor set to `default`.
- Admin a11y gaps fixed (labels, dialogs, drop zones, toggles).
- `api/_lib.js` mask comment corrected.
- Latest verification: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → **922 passed, 0 failed**
  (SQL suite actually ran). `npm run build` → success. `npm audit` → 0
  vulnerabilities. No configured server-only secret values were found in `build/`.

## 11. Checkout and shared-rate-limit follow-up (local only)

- Checkout reuses a cryptographically random, storage-persisted idempotency key
  for retries; the API rejects requests without a valid key. Checkout also
  states bilingually that payment is cash on delivery and no online payment is
  collected.
- Coupon creation always starts `usageCount` at zero; updates cannot change
  this server-maintained counter.
- Rate limiting uses Upstash when configured, falls back to the server-only
  `zshm_rate_limit` Supabase RPC, then to bounded per-instance counters. The
  additive `supabase/rate_limit_storage.sql` is not applied to any environment;
  without it or healthy Upstash, limits remain per-instance.
- `storage_hardening.sql` now creates a restrictive browser SELECT policy to
  prevent listing product object names when the migration executor can manage
  `storage.objects`; otherwise it reports the required Dashboard action.
- `reservedStock` remains deliberately unused. The revised atomic order
  migration must be applied on Production for this invariant to hold there.
- Latest local verification: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` →
  **968 passed, 0 failed** (temporary PostgreSQL 17 suite ran);
  `npm run build` → success; `npm audit --omit=dev` → **0 vulnerabilities**.
  The build contained no server-only environment variable names.
- This follow-up changed or added: `.env.example`, `api/_lib.js`,
  `api/admin/coupons.js`, `api/orders.js`, `docs/production-remediation-handoff.md`,
  `docs/security-production-checklist.md`, `package.json`,
  `scripts/test-checkout-idempotency.mjs`, `scripts/test-coupons.mjs`,
  `scripts/test-edge-transport.mjs`, `scripts/test-final-hardening.mjs`,
  `scripts/test-order-pricing.mjs`, `scripts/test-sql-concurrency.mjs`,
  `src/lib/orderIdempotency.mjs`, `src/pages/CartPage.js`,
  `supabase/rate_limit_storage.sql`, `supabase/storage_hardening.sql`, and
  `supabase/verify_production_security.sql`.
- No migrations, Vercel/Supabase settings, production data, deployment, or Git
  history were changed. Auth, Storage, migration and deployment state remains
  NOT VERIFIED; production launch is blocked until the documented rollout and
  live verification are completed.

## 12. Real 404 status for unknown paths (2026-11-02, local only)

- **Root cause:** the Vercel project was created with the **Create React App**
  framework preset (`vercel project inspect zashm`). That preset appends
  `{ "src": "/(.*)", "dest": "/index.html" }` to the build output *after*
  `vercel.json` is applied, so every unknown path returned `HTTP 200` with the
  SPA shell even though `vercel.json` has no catch-all rewrite. The route is not
  visible in `vercel.json`, only in `.vercel/output/config.json`.
- **Fix:** `vercel.json` now pins `"framework": null` ("Other" preset). The
  build output no longer contains the catch-all and keeps Vercel's own
  `{ "status": 404, "dest": "/404.html" }` route. `public/404.html` (already
  shipped) was rewritten as a small bilingual page with Home/Shop links; it is
  copied to `build/404.html` and served with status `404` and `noindex`.
- **Unchanged:** explicit SPA rewrites (`/shop`, `/cart`, `/checkout`,
  `/wishlist`, `/track`, `/admin`, `/product/:path*`), the trailing-slash 308
  redirect, all CSP/security headers, and `/api/*` routing — verified by
  diffing the pre/post `.vercel/output/config.json`.
- **Local verification:** `vercel build --yes` → no `/(.*) → /index.html`
  route, `{ "status": 404, "src": "^(?!/api).*$", "dest": "/404.html" }`
  present, `404.html` present in the static output; `npm test` → 1,023 passed,
  0 failed (temporary PostgreSQL 17 suite ran); `npm run build` → success.
- **Post-deploy verification (performed 2026-11-02, deployment
  `zashm-i7mzkf7f0-zashm.vercel.app` → production `https://za-shm.vercel.app`):**
  `/definitely-not-a-page`, `/random/deep/path`, `/assets/missing-abc123.js` and
  `/product-not-real` → **404** with the bilingual page (meta `noindex`,
  CSP/HSTS/X-Frame-Options still applied); `/`, `/shop`, `/cart`, `/checkout`,
  `/track`, `/wishlist`, `/admin`, `/product/1793586156664926`, `/404.html`,
  `/sitemap.xml` and `/robots.txt` → **200**; `/shop/` → **308** `/shop`;
  `/api/admin/orders` → 401, `POST /api/coupons/validate` → 400,
  `OPTIONS /api/coupons/validate` → 204 with the allow-listed origin only,
  `POST /api/orders {}` → 422. Deployed asset filenames are byte-identical to
  the local `build/`. The static 404 page renders without loading React and its
  Home/Shop links work.
- Do not remove `"framework": null` and do not switch the dashboard preset back
  to Create React App/Vite without re-checking that the soft 404 does not
  return.
- The deployment was made from the uncommitted working tree with explicit owner
  approval; the changes are **not committed** yet.

## 13. Product 404 middleware, dev-server fix, badge/copy polish (2026-11-02, local only)

### 13.1 Product soft-404 (crawler-facing real 404)

- **Problem:** `/product/<unknown-id>` still answered `200` with the SPA shell.
  The generic `404.html` route cannot know which product ids exist, so section 12
  only fixed unknown *paths*, not unknown *products*.
- **Fix:** root `middleware.ts` (Vercel Routing Middleware, `config.matcher =
  ['/product/:path*']`, `runtime: 'nodejs'` — the default edge runtime is
  deprecated). For product-detail URLs it validates the id shape, then
  checks `products_public` with the anon key, and returns a real `404` that
  reuses the shipped `public/404.html`, plus `x-robots-tag: noindex, nofollow`.
- **Crawler-gated by design:** the DB check only runs for crawler user agents
  (`Googlebot`, `Google-InspectionTool`, `bingbot`, link-preview bots, etc.).
  Shoppers keep the instant static shell, no extra round trip, and no storefront
  regression if the check is slow.
- **Fail-open contract** (`src/lib/product-exists.cjs`): `true` = exists,
  `false` = missing/malformed id, `null` = unknown (no config, timeout, non-2xx,
  bad payload). Only `false` produces a 404, so a Supabase outage can never hide
  a real product or break sharing links. The lookup timeout is 8s: local round
  trips measured 0.2–4.7s with spikes past 5s, and a shorter cap produced
  intermittent fail-open `200`s.
- **Module format (production incident, 2026-11-03):** the first deployment of
  this middleware answered `500 MIDDLEWARE_INVOCATION_FAILED` on every
  `/product/*` URL. Vercel compiles `middleware.ts` to CommonJS, but the helper
  was shipped as an ES module, so `require()` crashed with `ERR_REQUIRE_ESM`
  (confirmed in the deployment logs). The helper is now
  `src/lib/product-exists.cjs` (CommonJS) and the built function only does
  `require("./src/lib/product-exists.cjs")`. The deployment was reverted by
  redeploying a corrected build; `vercel rollback` was rejected by the plan
  ("upgrade to Pro"), so rollback must happen through a redeploy.
- **Pre-deploy artifact check:** `vercel build --yes`, then
  `require('.vercel/output/functions/middleware.func/middleware.js')` and call
  `default(request)`: real id + Googlebot → 200 + `x-middleware-next: 1`;
  `999999999` / `abc` / `0` + Googlebot → 404 with `x-robots-tag`; Chrome UA →
  200 + continuation. This tests the exact artifact Vercel runs, which
  `vercel dev` does not.
- **Continuation:** the Node.js runtime drops the body when the middleware
  returns `undefined`, so every pass-through returns `new Response(null, {
  headers: { 'x-middleware-next': '1' } })`. That is byte-for-byte what `next()`
  from `@vercel/functions` does; the helper is inlined to avoid adding a runtime
  dependency (installing the package pulled 4 high `npm audit` findings through
  `@vercel/oidc`/`zod`).
- **Client-side honesty:** `ProductPage` now sets `robots: noindex, nofollow` and
  removes the canonical (`clearCanonical()`) for the not-found state.
- **Do not move the matcher into `vercel.json`:** `proxy.matcher` conflicts with
  `config.matcher` (`vercel dev` reports "configure the matcher in only one
  location"). Keep `middleware.ts` as the single source.
- **Local verification (`vercel dev --listen 3005`, Node.js runtime):**
  - existing product + Googlebot → `200` (no false 404), 3/3;
  - `999999999` + Googlebot → `404` with the bilingual page and
    `x-robots-tag: noindex, nofollow`, 10/10 after the timeout bump
    (before it, slow Supabase round trips occasionally failed open to `200`);
  - `999999999` + Bingbot → `404`; `abc` / `0` + Googlebot → `404`;
  - link-preview bot (`facebookexternalhit`) on the real product → `200`;
  - normal Chrome UA → `200` (SPA not-found view, `noindex` in the head);
  - `/`, `/shop`, `/product`, `/cart`, `/checkout`, `/wishlist`, `/track`,
    `/admin`, `/404.html`, `/robots.txt` → `200`; `/api/auth` → `405`;
    `OPTIONS /api/coupons/validate` → `204`; `/api/admin/orders` → `401`;
  - `vercel build --yes` → `middleware.func` emitted, output route
    `{ middlewares: [{ middlewarePath: "middleware", continue: true,
    override: true }] }` for `/product/:path*`, `/product` → `/index.html`,
    `{ status: 404, dest: /404.html }` retained, `404.html` in static output.
- **Not verified locally:** Routing Middleware responses do not carry the
  `vercel.json` CSP/HSTS headers in the local proxy. Confirm on the deployment.

### 13.2 `vercel dev` recursion / port detection

- **Root cause:** `package.json` had `"dev": "vercel dev"`, so `vercel dev` tried
  to invoke itself (`DEV_RECURSIVE_INVOCATION`). Separately, a fixed
  `--port 3000` made it wait for a port the proxy never received
  (`DEV_PORT_DETECTION_TIMED_OUT`).
- **Fix:** `start`/`dev` are plain `vite`; `vite.config.js` reads
  `process.env.PORT` with a `3000` fallback and `strictPort: true`;
  `vercel.json` sets `"devCommand": "npm run start"`.
- **Verified:** `vercel dev --listen 3005` becomes ready; `/`, `/shop` → 200,
  `/api/auth` → 405, `OPTIONS /api/coupons/validate` → 204,
  `/api/admin/orders` → 401.

### 13.3 Cart/wishlist badge proximity

- **Problem:** badges were positioned against the 42px hit area, so they floated
  ~13–19px away from the 20px glyph and the wishlist/bag offsets differed.
- **Fix:** each header icon is wrapped in a 20px `position: relative` box
  (`iconWrapStyle`); both badges share `top: -5, right: -6`. The bottom-nav badge
  uses the same icon-anchored box with `top: -5, right: -5`. Counts are announced
  through `aria-label` ("Wishlist, 1 item" / "Shopping bag, 2 items"); the visual
  number is `aria-hidden` so it is not read twice.
- **Browser measurement (816×755, local):** both badges now overhang the icon by
  exactly 6px right / 5px top (previously wishlist 0/13 and bag 8/9).
- **Not verified:** real 320/375/768px emulation is unavailable in this
  environment; the bottom-nav badge was verified from computed inline styles and
  geometry only.

### 13.4 Governorate suggestions

`CartPage` renders `Cairo · القاهرة`: an explicit `{" · "}` separator (hidden
from screen readers) and `<span lang="ar" dir="rtl">` around the Arabic name.
Browser check at 816px: `innerText` is `Cairo · القاهرة`, `lang="ar"`,
`dir="rtl"`, no horizontal overflow.

### 13.5 Tests and build (local)

- `npm test` → **1,100 passed, 0 failed across 14 suites**; the SQL suite ran
  against a temporary PostgreSQL 17 cluster (no production connection).
  New `scripts/test-routing.mjs` → **63 passed** (crawler/id parsing, the
  true/false/null lookup contract, the 404 response, continuation, middleware +
  dev wiring).
  `scripts/test-final-hardening.mjs` → **165 passed** (section [12] badge,
  governorate and noindex assertions); `scripts/test-edge-transport.mjs` →
  **109 passed**.
- `npm run build` → success; `vercel build --yes` → success with middleware;
  `npm audit --omit=dev` → **0 vulnerabilities** (no dependency added).

### 13.6 Post-deploy verification (NOT performed for these changes)

1. Deploy only after owner approval; these changes are uncommitted.
2. `curl -A Googlebot https://za-shm.vercel.app/product/1793586156664926` → 200;
   `.../product/999999999` and `.../product/abc` → 404 with the bilingual page.
3. Confirm the middleware 404 carries CSP/HSTS/X-Frame-Options and
   `x-robots-tag: noindex, nofollow`.
4. Normal browser UA on a missing product still renders the SPA not-found view
   with `<meta name="robots" content="noindex, nofollow">` and no canonical.
5. Re-check header badges at 320/375/768/1440px and the bottom-nav badge at
   320/375px; WhatsApp and scroll-to-top stay visible above every layer.
6. If Routing Middleware is disabled or fails to build on the Vercel plan,
   `vercel build`/deploy output must be checked before assuming the product 404
   is live.

### 13.7 Admin image uploads: payload budget (2026-11-03, local only)

- **Symptom:** product images and size charts took a very long time and mostly
  ended in `Network error — could not reach the server` / `خطأ في الشبكة`.
- **Root cause:** the upload is a **base64 JSON** body (`{ file: 'data:…' }`).
  The client allowed a 3.5MB data URL (≈4.7MB body after JSON), which crosses
  Vercel's ~4.5MB request cap; the platform answers `413
  FUNCTION_PAYLOAD_TOO_LARGE` **before** the function runs, so the SPA never
  sees a JSON error. Measured from this network: a 4.5MB body → `413` after
  ~109–120s; a 1.4MB body → 24s. Two uploads ran in parallel, doubling the
  contention on a mobile uplink, so slow links dropped the connection first and
  surfaced as a generic network error.
- **Fix (client only, server contract unchanged):**
  - `src/components/admin/ImageUploader.js`: source files up to **15MB** are
    accepted and compressed on the canvas to **≤900KB** (WebP 0.82 at 1600px,
    with 1280/1024px JPEG fallbacks), so the data URL stays ≤**1.35MB** and the
    JSON body under ~1.4MB — a third of the platform cap.
  - uploads are **sequential** (`MAX_PARALLEL_UPLOADS = 1`) with one retry on
    status `0`/`408`/`502`/`503`/`504` and a visible `Uploading X of Y…`
    counter.
  - `413` keeps its own message ("Image is too large for the server"), so a size
    problem is never reported as a network failure.
- **Server side (unchanged):** `api/admin/upload.js` still caps the body at 4MB,
  decoded bytes at 3MB, and validates magic bytes; the Supabase bucket stays at
  5MB with a MIME allow-list. No limit was weakened.
- **Tests:** `scripts/test-final-hardening.mjs` section [13] parses the client
  constants and asserts the prepared body stays under 1.5MB and inside the
  server `MAX_BODY`, plus sequential upload, retry predicate and progress copy.
- **Measured payloads (from this network, unauthenticated → `401`):** the old
  3.5MB data URL produced a ~4.7MB body; a 4.5MB body → `413
  FUNCTION_PAYLOAD_TOO_LARGE` after 109–120s. The new 1.35MB data URL (1.41MB
  body) is accepted and answered in ~13.5s with no platform rejection.
- **Measured compression (Chrome, 4000×3000 source):** a gradient/typography
  image → 14KB WebP at 1600px; worst-case random noise → 1084KB at 1600px, then
  473KB JPEG at 1280px (631KB data URL). Both stay inside the budget.
- **Not verified:** the end-to-end upload could not be exercised because no
  admin session was available in this environment; the conclusion comes from the
  measured platform responses above and the code path, not a live upload.



### 13.8 Outage resilience: catalogue snapshot, same-origin image mirror, WhatsApp fallback (2026-11-07, local only)

> **SUPERSEDED in part (2027-01-02):** the catalogue snapshot, the
> `public/catalog-snapshot.json` storefront fallback, `scripts/resilience-exclude.json`,
> and the `--stamp` / `--skip-catalog` / `--skip-images` sync flags were removed
> because they could keep deleted products visible. The same-origin image mirror,
> `SafeImage` fallback, and WhatsApp hand-off remain current. See §13.54.

**Status (2026-11-07): implemented, committed (ae6deea), pushed, and deployed to
production (https://za-shm.vercel.app serves /assets/index-HD5wpGoL.css and
the empty backup at /catalog-snapshot.json).** No external account, credential,
credit card, or environment variable is involved.

No external account, credential, credit card, or environment variable is needed.
See `docs/security-production-checklist.md §4b` for the routine and verification
checklist.

- **Catalogue:** `src/store.js` still prefers `products_public`; on a
  network/5xx/empty failure it falls back to the same-origin
  `public/catalog-snapshot.json`, records `productsSource: 'snapshot'` and
  `productsDegraded: true`, and keeps the last persisted copy if the snapshot is
  missing too. `src/components/ui/OutageNotice.js` renders an inline backup
  banner with a WhatsApp action; it is never fixed-position, so it cannot cover
  the header, drawers, or the floating actions.
- **Images:** `src/components/ui/SafeImage.js` resolves live Supabase Storage →
  committed copy under `/media/<bucket path>` → placeholder. `src/lib/resilience.js`
  builds the same-origin mirror URL and refuses traversal or non-Supabase URLs.
  `vercel.json` serves `/media/*` with `Cache-Control: public, max-age=31536000,
  immutable`; upload filenames are random and never overwritten, so this is safe.
- **Orders:** `placeOrder` now returns the HTTP `status`; checkout offers the
  prefilled WhatsApp hand-off only on `0`/`408`/`≥500`, never on validation
  errors. The server stays authoritative and the Telegram notification path is
  unchanged.
- **Tooling:** `scripts/resilience-sync.mjs` writes the snapshot and copies the
  product/size-guide images into `public/media/`. It stores files atomically,
  skips byte-identical copies, refuses keys outside `products/`, rejects any
  single image above **1.5MB** (`MIRROR_MAX_FILE_MB`; stale mirrors of oversized
  files are removed and the run exits non-zero), and aborts past a **200MB**
  total budget (`MIRROR_MAX_MB`). `--prune` deletes mirrored files that no
  snapshot product references (and the empty folders); `--force-prune` is needed
  only when `products_public` itself returns zero rows. Product ids that must
  stay out of the backup without touching Supabase are listed in
  `scripts/resilience-exclude.json`. No R2 client or dependency remains.
- **Data shipped:** `public/catalog-snapshot.json` is intentionally **empty**
  (`count: 0`, `excludedIds: ["1793846979234526"]`) and `public/media/` contains
  no images: the only live row is the temporary/test product, which the owner
  asked to keep out of the shipped backup. Running the sync with `--prune`
  removed the previous 5 images (~1.0MB). Once a real product is published,
  remove its exclusion (if any) and re-run `npm run resilience:sync`.
- **Tests:** `scripts/test-resilience.mjs` — 106 passed, 0 failed, including the
  per-image/total limits, the exclusion list, the prune dry-run/real-run, and a
  check that the committed mirror contains only referenced images. Full
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` — every suite green (the real-PostgreSQL
  harness reports 475 passed, 0 failed). `npm run build` passes and the bundle
  contains no server secret.
- **Browser verification:** with `VITE_SUPABASE_URL` pointed at an invalid host,
  the homepage rendered the real product from the snapshot, showed the backup
  banner and the WhatsApp CTA, and loaded the images from `/media/products/…`.
  Live mode was verified separately on 2026-11-07 (commit ae6deea deployed):
  real Supabase images, no banner, Size Guide and selected-size pills identical
  (26/28/30px heights at 320/375/768px), review fields 13px at >=769px and
  16px at <=768px, WhatsApp FAB at `z-index: 30000`, clean console).
- **Still required (future, on first real product):** drop its id from
  `scripts/resilience-exclude.json` (if it was added) and run
  `npm run resilience:sync -- --prune`; review the new snapshot and the
  `public/media` size, then commit/push/deploy with explicit owner approval.
- **Deployment record (2026-11-07):** committed as `ae6deea`, pushed to
  `origin/main`, deployed by Vercel Git integration. Live bundle
  `/assets/index-HD5wpGoL.css` (matches local build hash) contains `review-form`
  and `data-size-value`; `/catalog-snapshot.json` returns the empty backup with
  `excludedIds: ["1793846979234526"]`. Full `npm test` (SQL 475/475) and
  `npm run build` passed with no secrets.

### 13.9 Optimistic confirmation during a database outage (2026-11-10, uncommitted)

> **SUPERSEDED 2026-11-22 — historical record only.** The owner reversed this
> decision: a shopper must NOT be told an unsaved order was confirmed. The
> current customer contract is in §13.12 below. Do not verify against this
> section.

**Owner decision (2026-11-10):** when the database is unreachable the shopper
must see NOTHING broken. They press PLACE ORDER and get the normal
"order placed / تم تنفيذ طلبك" confirmation. The Telegram alert still arrives
with the same order body plus a banner stating the order was NOT stored.

- **Server (`api/orders.js` + `api/_lib.js`):** `generateOrderId()`/`orderDate`/`createdAt`
  run before any DB call, so every path shares one `ZSH-…` reference. Client display
  data (`items[].unitPrice`, `client.{subtotal,discount,shippingCost,total}`) is
  kept for the alert only; money stays server-authoritative when the DB is healthy.
  `acceptPending(reason)` answers `200 { success: true, pending: true, order }`
  FIRST, then sends the alert (a hung Telegram cannot delay or break the response).
  A `responded` guard prevents a second write. Business refusals (stock, invalid
  coupon, missing/inactive product, idempotency conflict) still return real 4xx;
  only infra failures become "pending". Shipping stays server-derived via
  `getShippingCost(city)` (no DB needed). supabase-js retries network failures
  with 1s/2s/4s backoff (~7s); every checkout DB step now runs under a 3.5s
  `AbortSignal.timeout` deadline (3.7s measured end-to-end).
- **Pending alert (`buildPendingOrderMessage`/`buildPendingOrderActions`):** banner
  `⚠️ ZASHM | تنبيه: الداتابيز معطّلة والأوردر لم يُسجَّل` + reference + time +
  reason + `❗ العميل شاف رسالة «تم تنفيذ طلبك»` + amounts labelled
  `(حسب العميل، غير مؤكد)` only when `amountsFromClient`. Then the EXACT same
  `buildOrderTelegramMessage` body. Buttons: `💬 واتساب للعميل` (direct
  `wa.me/<customer>?text=<prefill>`), `📋 نسخ رقم الطلب`, `🛠 لوحة الطلبات`.
  No tracking link (no row). `ORDER_ALERT_TIMEOUT_MS=4000`, 2 attempts, 400ms
  retry.
- **Client (`src/store.js`, `src/lib/orderConfirmation.mjs`, `src/pages/CartPage.js`):**
  sends the client display fields; retries once on status 0/408 after 600ms;
  handles `payload.pending`; persists `pending`; on a pending order shows a
  reassuring line ("هنكلمك على رقمك لتأكيد تفاصيل الأوردر قبل الشحن.") and HIDES
  TRACK YOUR ORDER. `OutageNotice` banner + `.outage-notice` CSS were REMOVED
  (they were the "something is broken" signal the owner forbids); `.outage-order-cta`
  remains for the genuine client-side network failure, where the WhatsApp fallback
  is still shown because nothing would be recorded anywhere.
- **Browser proof (2026-11-10):** live build served on 127.0.0.1:4399 with
  Supabase = `outage-proof.invalid` and real Telegram creds. Customer saw
  "ORDER CONFIRMED" + reassurance, 0 console/page errors, no WhatsApp fallback,
  no TRACK button; HTTP 200 `pending:true`; Telegram `message_id 179` delivered
  with the new banner + same body + labelled amounts. Latency 3.68s.
- **Tests:** `scripts/test-order-outage.mjs` (49 passed), `scripts/test-notifications.mjs`
  (13 passed, [8]/[9]/[11] rewritten), `scripts/test-order-pricing.mjs` (125 passed,
  [11]-[14] + client fields), `scripts/test-resilience.mjs` (104 passed, [7] asserts
  the notice is gone). Full `npm test`: 25 suites · 2164 passed · 0 failed (SQL suite
  actually ran: 476 passed).

### 13.10 Product-page speed, logo, and prerender (2026-11-10, uncommitted)

- **Logo:** `public/zashm-z-monogram.webp` (4.1KB, 116px, q90) used in
  `src/components/shop/Header.js` + both `src/App.js` img tags (header + splash).
  `public/zashm-z-monogram.png` downscaled to 232×223 / 35KB, still used by
  `src/lib/seo.js` for the JSON-LD logo. Original backed up at
  `/private/var/folders/jt/xbz49b0n6_z32ssk5d3lsqww0000gn/T/agentconfig/zashm-z-monogram-original.png`.
- **Vite:** `vite.config.js` injects `<link rel="preconnect" href="<supabase-origin>"
  crossorigin/>` via `supabasePreconnect()` (confirmed in `build/index.html`).
- **ProductPage:** LCP image gets `fetchPriority="high"` / `loading="eager"` /
  `decoding="async"`; thumbnails `loading="lazy" decoding="async"`. `ProductCard`
  already had eager/lazy + async decode.
- **Prerender:** `scripts/prerender-products.mjs` writes `build/product/<id>/index.html`
  (directory index, NO `cleanUrls`, no `vercel.json` routing change). Injects
  title/description/canonical/OG/Twitter, preload after `<meta charset>`, Product
  JSON-LD (`id="zashm-product-jsonld"`, `<` escaped as `\u003c`), and a `<noscript>`
  fallback. Refuses non-numeric ids, `active === false`, shells without
  `<div id="root"></div>`. Best-effort `main()` (missing env/network/bad payload/
  missing build → log + exit 0). Deliberately does NOT apply
  `scripts/resilience-exclude.json` (live products still deserve metadata).
  `package.json` `build` = `vite build && node scripts/prerender-products.mjs`;
  `npm test` includes `scripts/test-prerender.mjs` (66 passed). Measured:
  `prerender: wrote 1 product page(s)`; raw page verified
  (`Jacket — ZASHM`, canonical/OG on `https://zashm-mo.vercel.app`,
  Supabase image preload, `EGP 2,500` noscript).
- **Caveat:** production serving of the prerendered file cannot be verified
  locally (Vercel CLI logged out). The directory-index approach relies on Vercel's
  default filesystem serving; if rewrites ever win over the filesystem the site
  still works (only no benefit). Middleware (`middleware.ts`) is unchanged.

### 13.11 Storefront weight, login budget, client errors, browser E2E (2026-11-19, uncommitted)

- **supabase-js out of the storefront bundle.** The only browser use was one
  `SELECT * FROM products_public` (uploads already go through
  `/api/admin/upload`). `src/lib/supabase.js` is now config +
  `fetchPublicProducts()` (plain `fetch`, throws on non-2xx/non-array so the
  snapshot fallback is unchanged); `src/store.js`, `src/lib/security.js` and
  `src/components/admin/ImageUploader.js` use it. `syncFromServer` also ignores
  an empty array so a blank response cannot wipe the cached catalogue. Build:
  no `vendor-supabase` chunk (was ~54 KB gzip), `index.html` modulepreloads only
  `vendor-react`, `vendor-motion`, `vendor-icons`; entry 103.40 KB / 33.97 gzip.
- **Per-account login budget.** `api/auth.js` keeps `login:<ip>:<email>` (5) and
  `login:<ip>` (20) and adds `login:acct:<email>` (12 / 15 min) so rotating IPs
  cannot brute-force one account. The three checks run in `Promise.all`; a
  successful login clears the IP+email and account budgets (not the per-IP one).
- **Client error reporting.** `POST /api/errors` (`api/_errors.js`, mounted
  through `api/auth.js` by a `vercel.json` rewrite because the Hobby plan caps a
  deployment at 12 Serverless Functions and this project is at the cap — 11
  handlers + `middleware.ts`): method guard,
  `errors:<ip>` 30 / 10 min, 8 KB body cap, every field sanitised/truncated, one
  greppable `CLIENT-ERROR` log line, and at most one Telegram alert per distinct
  error (6/hour/instance, 30-min dedupe, bounded map). No database, no PII, no
  echo. `src/lib/errorReporting.js` hooks `error`, `unhandledrejection` and the
  React boundary; max 5 reports/page, de-duped, `sendBeacon` → keepalive fetch,
  off in dev and on localhost, path only (no query string, no cookies).
  **No dashboard or stored history**: reports surface in Vercel logs and Telegram
  only.
- **Real browser E2E.** `scripts/test-e2e.mjs` builds `build-e2e/` against a local
  fixture catalogue, serves it with a tiny static server that mocks
  `/rest/v1/products_public` and `/api/*`, and drives headless Chrome over CDP
  with Node 22's global `WebSocket` (no Playwright/Puppeteer dependency). Journey:
  home renders 2 cards → product route/title/price → colour + size → add to bag →
  toast + mobile bag badge → drawer → reload keeps the bag (500 EGP) → empty
  checkout marks required fields and never calls `/api/orders` → 404 view → zero
  console errors. 24 passed locally. CI now uses Node 22 and runs it via
  `npm test`; a missing browser is a hard failure when `CI=true` and a loud SKIP
  otherwise.
- **Tests.** New `scripts/test-error-reporting.mjs` (54 passed, including a
  guard that the deployment stays within the 12-function cap) and a
  `[13] per-account login budget` section in `scripts/test-sessions-admin.mjs`
  (84 passed). `scripts/test-edge-transport.mjs` now also scans `api/_errors.js`
  and accepts the `Promise.all` limiter shape (113 passed). Full local run:
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 0 failed, SQL suite 490 passed on real
  PostgreSQL 17; `npm run build` passes, no secret in the bundle.
- **Deploy note:** the first `vercel --prod` attempt was rejected by the Hobby
  plan ("No more than 12 Serverless Functions"); the endpoint was then mounted
  on `api/auth` and `vercel build` confirms 11 API functions + middleware = 12.
- **Deployed 2026-11-19** as `zashm-hsrkfkuna-zashm.vercel.app` (production
  https://za-shm.vercel.app), from commit `89fbcef`. Production verified:
  `/api/errors` GET → 405, OPTIONS → 204, POST `{}` → 400 (mount works, no
  alert); `/api/auth` GET → 405; unknown path → 404; home serves
  `index-0QRKP_W8.js` with modulepreloads for react/motion/icons only and no
  supabase chunk; the deployed entry has zero `createClient` and one
  `products_public` read; headless Chrome at 390px rendered 2 cards and the
  wordmark with no overflow and no uncaught errors; a product card opened
  `/product/1794943849613141` (T-SHIRT, EGP 880, size M preselected,
  add-to-bag enabled).

### 13.12 Honest outage reply, status precondition, public POST CSRF (2026-11-22, uncommitted)

This supersedes §13.9. Products/catalogue data are explicitly outside this
change and remain the owner's responsibility.

- **C3 — outage reply.** `api/orders.js` `acceptPending(reason)` now answers
  **202 Accepted** with `success: true, pending: true, order`, plus
  `message: 'We received your order and will confirm it shortly.'` and
  `messageAr: 'استلمنا طلبك وسنتأكد منه قريبًا.'`. No fake confirmation, no
  tracking URL, no "confirmed" or "تم تنفيذ طلبك" string. The Telegram owner
  alert now says the customer saw that exact pending line. `apiFetch` treats 202
  as success; `src/store.js` persists `pending` on the confirmation; `CartPage`
  shows a distinct pending receipt (temporary reference, "to be confirmed",
  estimated total, no TRACK button) and **keeps the idempotency key** so a retry
  reuses the same key and cannot create a duplicate once the DB returns.
- **C2 — status precondition.** `src/store.js` captures the status on screen
  (or the value captured when the final-status dialog opened in `AdminApp.js`)
  and sends it as `expectedStatus`; `api/admin/orders.js` uses it as
  `p_expected_status`. A stale tab now gets `409 { code: 'status_changed' }`
  instead of overwriting a newer transition. Legacy callers that omit it still
  fall back to the freshly read row. Non-standard legacy status strings are
  accepted as preconditions (the RPC compares plain text); only syntactically
  malformed values get 422.
- **Public POST CSRF.** `enforceMutationOrigin(req, res)` (Origin allow-list)
  runs before any body read on `/api/orders`, `/api/reviews`,
  `/api/coupons/validate` and `/api/errors`; `readBody()` rejects explicit non-JSON
  Content-Types with **415**. A cross-site form cannot drive these routes.
  Production `ALLOWED_ORIGINS` must contain the exact customer-facing origin.
- **Product images.** `api/admin/products.js` requires HTTPS for the single
  `image` field on create, import and PATCH. `data:`/`javascript:`/`http://`
  values are refused with 422. `images[]` was already filtered.
- **Tracking.** The signed `tk` is stored in tab-scoped `sessionStorage` keyed
  by order id so a refresh of the secure link still works; it is still stripped
  from the address bar. `vercel.json` adds edge `noindex` for any `?track=` /
  `?tk=` query URL (the SPA also serves tracking at `/`).
- **Local proof (this session):** focused suites and full `npm test` pass with
  **0 failed** (real PostgreSQL suite ran); `npx vite build` to a temp outDir
  passes with no secret in the bundle. **No production verification was made.**
- **C4 — RESOLVED (owner-run 2026-11-22).** The owner ran the read-only count
  query and pasted the aggregate rows (no PII). Final state: `admins=1`,
  `total_users=1`, `total_orders=0`, `cancelled_orders=0`,
  `nonzero_reserved_stock=0`, `total_products=1`, `active_products=1`,
  `total_coupons=1`, `active_coupons=1`. The owner deleted all orders on this
  date (pre-deletion `total_orders=9`) and explicitly confirmed that keeping a
  single admin is intentional. The old 2-admin / 8-order baseline and the
  audit's 3-admin / 9-order figure are historical and superseded; see
  `docs/security-production-checklist.md` for the updated baseline. Note: a raw
  `DELETE FROM public.orders` does not reconcile stock or coupon usage — that
  only happens inside `atomic_delete_order` — so a read-only drift check is
  advisable if the deletion was not made through the RPC.

### 13.13 Growth readiness — paged admin API, Speed Insights, local load test (2026-11-23, uncommitted)

Owner-approved scope: lists-only pagination (analytics/notifications keep full
snapshots), Speed Insights via the `@vercel/speed-insights` SDK, and a load test
on isolated local data only. **Nothing here was committed, pushed or deployed.**

- `GET /api/admin/products` and `GET /api/admin/orders` accept optional
  `page`/`pageSize`. With no params the legacy full-list response is unchanged
  (dashboard, 10s poll, notifications, CSV and KPIs depend on it). With params
  the handlers issue one exact head count plus one `.range()` query and return
  `pagination: { page, pageSize, total, totalPages, hasPrev, hasNext }` shaped
  like the UI's existing `paginate()` helper. Params are clamped; raw DB errors
  are never echoed. Orders sort by `date DESC, id DESC` so equal timestamps
  cannot duplicate or skip a row across pages. The exact head count and the
  page query are two statements, so a concurrent insert/delete can make the
  displayed `totalPages` briefly stale; the page itself stays valid and the
  pager clamps out-of-range pages. Regression proof:
  `scripts/test-admin-pagination.mjs` (51 assertions), plus the existing
  products/PII-limit suites.
- Speed Insights is injected once from `src/index.js`. `src/lib/speedInsights.mjs`
  drops datapoints for `/admin`, `/cart`, `/checkout`, `/wishlist`, `/track` and
  `?track=`/`?tk=` URLs. `vercel.json` CSP now allows `va.vercel-scripts.com`
  (script) and `vitals.vercel-insights.com` (fallback intake) only. The SDK is
  available on all Vercel plans; querying metrics through `vercel metrics`
  still requires a Speed Insights Plus subscription. Proof:
  `scripts/test-speed-insights.mjs` (20 assertions), `npm run build`, bundle
  scan showing only the public anon JWT.
- Local load test (not production): PostgreSQL 17.10, 8 vCPU Mac, synthetic
  2,000 products / 5,000 orders, pgbench mixed read/write script, 60 s per
  level. 50 clients: 13,075 TPS, p50 1.94 ms, p95 10.56 ms, p99 27.50 ms.
  100 clients: 5,904 TPS, p50 8.11 ms, p95 64.54 ms, p99 138.72 ms.
  300 clients: 4,556 TPS, p50 24.92 ms, p95 286.58 ms, p99 473.64 ms.
  Zero failed transactions at every level. This measures the database layer
  only (no HTTP/Vercel/PostgREST/Auth), and the local cluster allowed 400
  direct connections — the live project reports `max_connections = 60`, so a
  real 300-client burst must go through the Supavisor pooler.
- Full `npm test` (including the real PostgreSQL concurrency suite) and
  `npm run build` pass; `npm audit --omit=dev` reports 0 vulnerabilities.
  Supabase plan label is not exposed by the Management API here, but the live
  entitlements (1-day logs, no backups/HA/read replicas, 50 MB max upload,
  `max_connections = 60`) match the Free tier. Measured usage is far below the
  official Free quotas; **no Supabase upgrade is justified by current evidence**.
- Deployment approval is still required before the CSP/SDK changes take effect
  in production; after deployment, verify the injected script and that private
  routes emit no Speed Insights events.

### 13.14 WhatsApp button pre-fills the full order message (2026-11-24)

Owner reported that tapping the Telegram WhatsApp button opened a chat with only
the order number and tracking link, not the confirmation text that arrived in
Telegram. The old minimal `?wa=1` prefill from the 2026-11-20 hardening is
therefore superseded for the verified hand-off only.

- `api/orders.js`: after `verifyTrackToken` succeeds, the `?wa=1` branch builds
  `buildOrderTelegramMessage(order, order.tracking_url)` — byte-identical to the
  Telegram body, including the STORED tracking link and its original token — and
  redirects to `whatsAppDeepLink(order.phone, message)`. The read path no longer
  mints a fresh `tracking_url` (it only supplies one for legacy rows without a
  stored link). The redirect remains `Cache-Control: no-store`, the button URL
  remains short and token-only, and no message content is logged. This applies
  to both Vercel and the Cloudflare Worker because the Worker reuses
  `api/orders.js`.
- `api/_lib.js`: removed the now-unused `buildOrderHandoffPrefill` helper.
  `buildWhatsAppPrefillMessage` stays in use for the database-outage alert.
- Security trade-off accepted by the owner: the final `wa.me` URL necessarily
  contains the customer details because WhatsApp prefill has no out-of-band
  channel. They stay out of the Telegram button URL, server logs and cached
  responses; the signed token is still the only credential for the redirect.
- Regression proof: `scripts/test-notifications.mjs` asserts the button URL has
  no PII while the full confirmation does; `scripts/test-final-hardening.mjs`
  asserts the decoded `?wa=1` redirect equals the exact Telegram message and
  still requires a valid token, one DB lookup and a no-store response.
- **Deployment (owner-approved 2026-11-24, direct Production only):** deployed
  to Cloudflare Worker `zashm` with
  `wrangler deploy --config wrangler.production.toml --tag wa-full-prefill-20261124`.
  New Version `290b79bc-79a9-4601-96f9-b20518ca1610` is active at 100% in
  deployment `0ccec3c5-0bad-46d2-993a-0347b8d73dff`
  (`2026-11-24T19:19:59.778466Z`). The previous rollback target remains Version
  `e0c390f5-7e70-49a0-ac73-200a3da4eec6` / deployment
  `daaea4fe-f226-4fb2-a27f-2f71ceabe268`. No assets changed (46 files reused),
  no secret rotated and no Vercel/Supabase/DNS change. A read-only fetch of the
  live Worker script confirms the new `if (!order.tracking_url)` guard and
  full-message hand-off are present and the
  old minimal helper is absent. GET-only smoke: 13 routes returned the expected
  statuses (pages 200, unknown 404, admin API 401, unauthenticated track
  200 `{found:false}`) with noindex on every response. No commercial test order
  was placed, so the live full-message prefill itself was not exercised; it is
  proven by the handler tests and the deployed script check.

### 13.15 Newest sort keeps a neutral pressed state (2026-11-24)

Owner reported that the `Newest` sort beside `Filter` turned yellow/gold when
pressed. `src/index.css` now keeps the smoked-glass dark surface on
`:active`/`:focus`/`:focus-visible`, brightens the border/text, and adds a
neutral white keyboard focus ring; the champagne fill and dark-chevron swap are
gone. The small gold chevron remains by design (it is not a fill). Sorting,
focus/blur behaviour and the stored selection are unchanged. `ShopPage.js`
only updates stale comments; static and browser tests were updated to reject a
gold fill.

Verification: `node scripts/test-ux-fixes.mjs` → 115 passed / 0 failed,
`node scripts/test-e2e.mjs` → 36 passed / 0 failed (real headless Chrome),
`ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 37 scripts / 4112 passed / 0 failed with
the real PostgreSQL 17 suite running (495 passed), `npm run build` →
`index-9KxDlqjO.js` + `index-CMXKf8h2.css`, and `git diff --check` clean.
Browser inspection on the local shop page confirmed the focused control kept
`rgb(21, 21, 21)` with a white overlay and neutral border while the chevron
stayed gold. Reviewer sign-off was APPROVE with no Blocker/High/Medium finding;
the one Low test-strength note (focus-ring cascade order) was fixed.

- **Deployment (owner-approved 2026-11-24, direct Production only):** the final
  Worker version is `1392dfc3-2454-484d-8e88-e05e54c7b86a`, active at 100% in
  deployment `fc0f7712-6354-423b-ac08-30d4aa950332`
  (`2026-11-24T19:55:24.139763Z`, tag `sort-neutral-final-20261124`). The first
  deployment with this change (`502b2feb-614c-4b6f-b014-42f1785489e9` /
  `2ca10c45-052f-42e4-85bf-07479161c31c`) was immediately superseded because
  `build:production:prep` had baked a placeholder anon key and
  `production-prep.invalid` sitemap origin. The final build used the real
  Production public origin and anon key at build time, with no service-role
  secret in the bundle; live asset checks confirmed the real sitemap URL, new
  hashed assets, neutral press CSS, absence of the old gold fill, and retained
  WhatsApp markers. GET-only smoke covered 13 routes with the expected statuses
  (pages 200, unknown 404, admin API 401, unauthenticated track 200) and noindex
  on every applicable response.
- **Rollback:** prefer the last known-good stable version
  `290b79bc-79a9-4601-96f9-b20518ca1610` / deployment
  `0ccec3c5-0bad-46d2-993a-0347b8d73dff` (§13.14). The immediate preceding
  version `2ca10c45-052f-42e4-85bf-07479161c31c` is not a recommended rollback
  target because its assets came from the placeholder prepared build. No
  Supabase, Vercel, DNS or secret setting was changed.

### 13.16 Public tracking checkmarks reuse the admin status colours (2026-11-24)

Owner liked the coloured checkmarks in the admin order status timeline and asked
for the public Track Order page to use the same colour style. The supplied
screenshot is a Display P3 capture; converting its sampled node colours to sRGB
gives exactly the `AdminApp.js` palette: Pending `#f39c12`, Confirmed `#3498db`,
Processing `#9b59b6`, Shipped `#c9a84c`, Delivered `#27ae60`.

- `src/pages/TrackOrder.js`: `Delivered` is aligned from `#2ecc71` to the admin
  `#27ae60`; every timeline step publishes `--step-color` and a matching
  `--step-glow` from `STATUS_COLORS[step]`. No tracking, token or API logic
  changed.
- `src/index.css`: reached nodes are now filled with their step colour and use
  a white tick instead of the champagne gradient/dark tick; reached and current
  labels use the same colour, and the current ring uses the step colour. The
  gold rail between steps is unchanged, matching the admin timeline.
- Regression proof: `node scripts/test-ux-fixes.mjs` → 116 passed / 0 failed,
  including a new assertion that all six `STATUS_COLORS` equal the admin values
  and that no gold gradient survives on a reached node. `node scripts/test-e2e.mjs`
  → 42 passed / 0 failed in real headless Chrome: a signed tracking fixture
  renders Pending/Confirmed/Processing as `rgb(243,156,18)`,
  `rgb(52,152,219)` and `rgb(155,89,182)` with no horizontal overflow.

The first full run failed only because the stale `build-production/` artifact
from §13.15 lacked the baked `noindex` meta tag. It was rebuilt with
`ZASHM_STOREFRONT_NOINDEX=1`, the real Production public origin and anon key,
and the product prerender; the bundle verification then reported no problems.
Final verification: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 37 scripts / 4119
passed / 0 failed (real PostgreSQL 17 suite ran: 495 passed), `npm run build` →
`index-B4VjJ2E2.js` + `index-DWikO4B4.css`, `git diff --check` clean, and a
secret scan found no staging ref, placeholder key, service-role name, session
secret or Telegram token in the 36-file artifact.

- **Deployment (owner-approved 2026-11-24, direct Production only):** Cloudflare
  Worker `zashm`, tag `track-status-colors-20261124`. Active version
  `f06cfd8e-ac68-4550-9269-9ba0c42f3b4a` at 100% in deployment
  `79e44e77-a0b7-4c7d-8958-1fd0da8309ab`
  (`2026-11-24T21:08:28.613717Z`). Live asset checks confirmed the new hashed
  JS/CSS, `--step-color`/`--step-glow`, `#27ae60`, no old `#2ecc71`, the baked
  `noindex` meta, the real canonical sitemap and no placeholder/staging values.
  GET-only smoke covered 13 routes with the expected statuses and `noindex` on
  every response.
- **Rollback:** redeploy version `1392dfc3-2454-484d-8e88-e05e54c7b86a` /
  deployment `fc0f7712-6354-423b-ac08-30d4aa950332` (§13.15). No Supabase,
  Vercel, DNS or secret setting was changed, no commercial test order was
  placed, and no commit or push was made for this change.

### 13.17 Legacy Worker cleanup and Vercel → Cloudflare 307 (2026-11-25)

- Only the unused legacy Worker `zashm-stage3` was deleted with owner approval.
  Production `zashm` and Staging `zashm-staging` remain live with the baked
  `noindex, nofollow, noarchive` header. Pre-delete deployment history was
  captured; `npx wrangler delete zashm-stage3 --force` succeeded and the old URL
  now returns 404. Full evidence is in `docs/cloudflare-migration.md`.
- Owner-approved Vercel Production redirect: the public alias
  `za-shm.vercel.app` now answers **307** to
  `https://zashm.za-shm.workers.dev/:path*`. Vercel's `/:path*` did not match the
  empty path, so attempt 1 (`dpl_C3Y6nE9rZR1pefaxUq1mQRCzmXWX`) failed one
  assertion (`/` stayed 200), was rolled back immediately, and its deployment
  was kept idle. Attempt 2 added an explicit `{ "source": "/" }` rule and was
  the only other Production deploy: `dpl_9DfBJfoD3hWqFpukeCGEL9R6BsnQ`
  (`zashm-d8e3ip8v1-zashm.vercel.app`), READY, target production.
- `node scripts/test-vercel-cloudflare-redirect.mjs --expect-redirect` →
  **21 passed / 0 failed** after review tightened the script (the earlier run
  reported 35, of which 16 were no-op SSO skips counted as passes). The 307 and
  exact `Location` with preserved path/query are proven for the public alias on
  `/`, `/?probe=123`, `/shop`, `/product`, `/cart`, `/checkout`, `/admin` and
  `/track?track=…&tk=…`; the tracking query reached Cloudflare intact. The two
  SSO-gated aliases are asserted separately to still challenge with Vercel SSO
  and are not counted as redirect passes. Both preview aliases still answer
  302 to `vercel.com/sso-api`. `OPTIONS` and `POST` from the old Vercel Origin
  stay fail-closed (no CORS grant / 403 before any handler), so no CORS or CSRF
  weakening was introduced and no order was created. No Supabase, Cloudflare,
  DNS, secret or SSO setting was changed.
- **Client impact:** session/CSRF cookies are host-only and cart/wishlist are
  origin-scoped, so admins must log in again on Cloudflare and an old Vercel bag
  must be rebuilt. Tracking tokens live in the URL and survive the redirect;
  cash-on-delivery has no payment session to lose.
- **Rollback:** restore the three aliases to
  `dpl_C38pB3xWTz7RQaBq8YFGF3Kt5dBC` with the literal `vercel alias set`
  commands in the **Rollback** section of `docs/cloudflare-migration.md`; no
  database rollback is needed. That original deployment was never deleted.
  This is documentation only — no rollback was performed in this review.

### 13.18 Storefront performance release (2026-11-25, owner-approved)

- Deployed local commit `5f62e15c36dae70db3ba5800a548c398cf6f6a1b` to the
  production Worker without push, Vercel, DNS, Supabase, secret or data changes.
  Version `1ead16fb-85c8-440c-8672-babbca38101a`, deployment
  `8968cc7e-dd47-4f6d-bf38-98aed61aef9b`, tag `perf-5f62e15`, 100%. The build
  used the real Production origin and public anon key, produced
  `index-DgN9MCIU.js` and `index-C5S0Kll9.css`, and was prerendered for two real
  product pages.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 39 suites / 4263 passed / 0
  failed (SQL 495 / 0, not skipped); `npm run build` passed;
  `npm run verify:production:config` → `READY: 0 problem(s)`; `git diff --check`
  clean; read-only final review found no Blocker/High/Medium finding. The 39-file
  artifact scan found only one `anon` JWT, no service-role/session-secret/
  Telegram/Upstash value and no Staging, Vercel or placeholder reference.
- Post-deploy proof: nine smoke routes passed (200 with CSP and
  `noindex, nofollow, noarchive`; unknown route 404); canonical and sitemap stay
  on `https://zashm.za-shm.workers.dev`; live CORS grants only the canonical
  Origin; eight Worker secret names unchanged; browser console errors 0 on
  `/shop`, a real product, `/cart` and `/checkout`; `/shop` image priority is
  `eager/high` for the responsive first row and `lazy/low` for the rest. No
  order, payment, product, coupon, stock or customer row was created or changed.
- Lighthouse after deployment was variable: mobile `/shop` score 0.62–0.86 with
  CLS 0, real product 0.82–0.83 with CLS 0, `/cart` 0.85–0.92 with CLS 0,
  `/checkout` 0.74 with CLS 0, desktop `/shop` 0.56–0.61 with CLS ~0.0015.
  TTFB and LCP depend on the edge and Supabase image download; field RUM was not
  collected and the owner accepted lab-only verification.
- Rollback: redeploy retained version `2d53453a-689b-441a-9e9e-5289c8988cd6` /
  deployment `fc618b23-3244-4d8f-8e70-46ce4b2234ff`, or the older
  `f06cfd8e-ac68-4550-9269-9ba0c42f3b4a` /
  `79e44e77-a0b7-4c7d-8958-1fd0da8309ab`. Git-local rollback is
  `git revert --no-edit 5f62e15`. No database, Vercel alias, DNS or secret
  rollback is required.

### 13.19 Cloudflare Images egress proxy (2026-11-25, owner-approved)

- Deployed a working-tree change directly to Worker `zashm`, finally as version
  `698ec41c-3698-4db8-9793-911eeab4d906`, deployment
  `11086225-df23-4546-8e9d-bee810de3e3d`, 100%, created
  `2026-11-25T03:15:59.784239Z`. After deployment, the owner approved committing
  and pushing it as `1257cc1ffcf89210e6d3713c2fdef0fbcf66dc61` on
  `origin/cloudflare-migration`; the deployed Worker matches that commit. No
  Vercel alias/deployment, DNS, custom domain, Supabase setting/metadata, secret
  or product/order/coupon/data write was made. The final deployment command
  included the tag `image-proxy-qvalue-20261125`; the earlier image-proxy version
  `ad093362-6c7b-41b8-9e40-b6102b25fb00` / deployment
  `96a1be4f-ff2c-4f04-b763-557ebe70185a` is retained as an intermediate rollback
  target.
- Storefront images now use `/img/v1/w160|w480|w1200/<base64url key>` (cards
  expose 480w/1200w `srcSet`; hero/zoom use 1200; thumbnails use 160). The Worker
  applies `cf.image` with a negotiated concrete format, caches it at the edge
  with immutable browser caching, and falls back to the original Supabase URL
  and the `/media` mirror path (currently empty until synced). OG/Twitter/JSON-LD
  keep the original Supabase asset.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 40 suites / 4373 passed / 0 failed
  (SQL 495 / 0, not skipped); `npm run build` passed; production rebuild used the
  real origin/public anon key; `npm run verify:production:config` →
  `READY: 0 problem(s)`; `git diff --check` clean; Cloudflare dry-run succeeded
  with unchanged bindings (1170.66 KiB / 214.68 KiB gzip). Two review passes
  found six issues and each was fixed with a regression test: format-specific
  cache keys, no forwarded `Range`, no immutable caching of the untransformed
  fallback, no HEAD cache-hit body, `Accept` q-value parsing, and docs that
  overstated the currently empty `/media` mirror.
- Live proof: nine route smokes passed; a real product image served 60153 AVIF
  bytes at `w1200` from 120634 original bytes, 24579 at `w480` and 3176 at
  `w160`, with `x-zashm-image: transformed` then `hit`; AVIF/WebP/JPEG were
  distinct; a query buster still hit cache; invalid key → 404 and POST → 405.
  After the final redeploy, `image/avif;q=0,image/webp` served WebP and
  `image/avif;q=0,image/webp;q=0,*/*;q=1` served JPEG. Browser checks showed zero
  direct Supabase Storage image requests and zero
  console errors on shop, product, cart, checkout and track. Lighthouse emitted
  accessibility/best-practices/SEO 1/1/1 with no failures; no performance score
  or field CWV was collected, so the earlier accepted LCP/TTFB caveat remains.
- Rollback: redeploy the intermediate image-proxy version
  `ad093362-6c7b-41b8-9e40-b6102b25fb00` / deployment
  `96a1be4f-ff2c-4f04-b763-557ebe70185a`, the perf version
  `1ead16fb-85c8-440c-8672-babbca38101a` /
  `8968cc7e-dd47-4f6d-bf38-98aed61aef9b`, or the retained hardened version
  `2d53453a-689b-441a-9e9e-5289c8988cd6` /
  `fc618b23-3244-4d8f-8e70-46ce4b2234ff`. No database, Vercel, DNS or secret
  rollback is required. Git-local rollback is
  `git revert --no-edit 1257cc1ffcf89210e6d3713c2fdef0fbcf66dc61`.

### 13.20 Final launch caveats still open (2026-11-25)

- The owner asked that `Conditional Go` not be changed until three caveats are
  closed: production SQL verification, custom-domain decision, and real-device
  viewport/performance checks. See
  `docs/final-launch-checks-2026-11-25.md` for the exact owner steps and the
  read-only evidence already collected. SQL is now complete; the local
  browser matrix in §2.3 passed at 320/375/768/1440px against live Worker
  content, but real devices and the domain decision remain.
- SQL: no Management token/DB connection string exists here, so only REST
  probes were run. They confirmed anon isolation, the Phase 3 flags, zero
  non-zero `reservedStock` and read-only counts (`products=2`, `users=1` admin,
  `orders=3`, `coupons=1`). The owner will run
  `supabase/verify_production_security.sql` **plus Extra A–D** in
  `docs/final-launch-checks-2026-11-25.md` §1.4. Trigger functions are not
  exposed as RPCs, and the supplied file does not cover all four functions,
  triggers or the post-deletion drift check. Owner results closed the grant
  finding via `supabase/revoke_public_execute_valid_variant_stock.sql`, but
  §1.5 found that `handle_new_user()` cannot provision a user and `users.role`
  defaults to `manager`; the owner approved and ran
  `supabase/fix_auth_user_provisioning.sql` with `verdict = PASS`, role default
  now `support`, pinned `search_path`, unchanged single auth trigger, and clean
  grants. The owner confirmed the current counts are expected, so the SQL gate
  is complete.
- Devices: in this environment, against the live Worker, the connected browser
  cannot emulate 320/375/768/1440px (CSP sandbox gives iframes an opaque origin;
  `window.resizeTo` is ineffective). This does not invalidate the earlier
  local-proxy matrix in `docs/cloudflare-migration.md`. Lab trace on live
  `/shop` showed 0 long tasks, and its 2 image requests were both cached AVIF
  proxy hits with 0 direct Supabase image requests. The owner will test on
  personal devices and report screenshots/CWV where available.
- Domain: no card is available, so the owner accepted the temporary/permanent
  canonical origin `https://zashm.za-shm.workers.dev` with `noindex`. No DNS,
  custom-domain, Vercel alias or `noindex` change was made.

### 13.21 Owner-approved code deploy of dce2c49 (2026-11-27)

- Approved scope: code only — commit
  `dce2c4931aa5c8617c9408baae651a83879610a8` from `main` to Worker `zashm`.
  No `noindex` removal, indexing, domain/DNS/Route/Zone, secret/env, SQL,
  Supabase setting or production data change was approved or made. The
  temporary canonical origin remains `https://zashm.za-shm.workers.dev`.
- Gates: local HEAD and `origin/main` both `dce2c49`; CI run `46008740011`
  `completed/success` for that SHA; `CI_ONLY_DO_NOT_DEPLOY` absent;
  `ZASHM_BUILD_DIR=build-production npm run artifact:assert-deployable` →
  `READY TO DEPLOY`; `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 40 suites /
  4349 passed / 0 failed (SQL 495 / 0, actually run); `npm run build` passed;
  Wrangler config/secret names unchanged and dry-run clean.
- Deployment: tag `release-dce2c49`, message
  `dce2c49: storefront states, a11y, cart labels and release gates`. Worker
  version `e3a69c62-1607-4a50-b536-fc47ae48484e` serves 100% traffic;
  live hashes are `index-BwzHvfEM.js` / `index-DERsNCzr.css` with immutable
  caching. The previous 100% version
  `14d48837-2908-4f2f-a2d1-1ce0c1fd228f` is retained for rollback.
- Verification: 17 HTTP smokes passed; every HTML route plus sitemap/robots
  kept `X-Robots-Tag: noindex, nofollow, noarchive` and prerendered robots
  meta; CSP, strict 404, admin/auth 401s, bad-Origin 403, anon isolation and
  zero object-name exposure were confirmed. Browser HTML pages had zero
  console errors and no real 404s. `node scripts/test-storefront-a11y-seo-fixes.mjs`
  → 67 passed / 0 failed, including the `Standard` cart label. Tracking and
  WhatsApp invariants were checked live. Full details are in
  `docs/cloudflare-migration.md`.
- Monitor `aut_21d492678001vml80l2GDprA3T` returned explicit `PASS` at
  `2026-11-27T14:08:22.965Z` after 6 clean checks covering all four groups.
- Caveats: hydrated public pages rewrite the robots meta to `index, follow`,
  but the HTTP header and prerendered meta remain `noindex`; changing the DOM
  meta requires a new approved deploy. The 320/375/768/1440 matrix was not
  re-run in this environment (viewport emulation unavailable); the earlier
  local-proxy matrix remains valid. SQL could only be probed through anon REST
  because no Management token/DB connection string exists here.
- Status: **READY** for this code-only release, with the temporary workers.dev
  URL and full HTTP-level noindex unchanged. Rollback command:
  `npx wrangler rollback 14d48837-2908-4f2f-a2d1-1ce0c1fd228f --config wrangler.production.toml`.

### 13.22 Free-shipping progress bar + admin save cursor (2026-12-01, owner-approved)

- Approved scope (owner, 2026-12-01): commit and push the working tree to
  `main`, then deploy to Worker `zashm`. Code only — no `noindex` removal,
  indexing, domain/DNS/Route/Zone, secret/env, SQL, Supabase setting or
  production data change was approved or made. The temporary canonical origin
  remains `https://zashm.za-shm.workers.dev`.
- Commits: `83eab64` (free-shipping bar, server threshold, tests) and
  `94111f9` (product-card copy). Pushed `730c6b7..94111f9` to `origin/main`.
- Shipped rule: free shipping on an items subtotal (before discount) of
  **EGP 2,500**, every governorate. `getShippingCost(city, subtotal)` in
  `api/_lib.js` is authoritative for `api/orders.js` and
  `api/admin/orders.js`; `src/lib/egyptCities.js` mirrors it for display only.
  The bar is presentational (home, product, bag, checkout, mini bag) and cannot
  grant free shipping to a tampered client. The confirmation and pending-order
  Telegram messages drop the shipping line at the threshold.
- Gates: local HEAD and `origin/main` both `94111f9`; CI run `46551256187`
  `completed/success` for that SHA; `ZSHM_REQUIRE_SQL_TESTS=1 npm test` →
  51 suites / 4552 passed / 0 failed (SQL suite 495 / 0, actually run on the
  temporary PostgreSQL 17 cluster); `npm run build` → `READY TO DEPLOY`;
  `npm run verify:production:config` → 0 problems;
  `ZASHM_BUILD_DIR=build-production npm run artifact:assert-deployable` →
  `READY TO DEPLOY`; artifact secret/placeholder scan clean; Wrangler dry-run
  clean (50 files, 1178.23 KiB, bindings unchanged).
- Deployment: tag `release-94111f9-free-shipping`, message
  `94111f9: free-shipping progress bar and calmer admin save cursor`. Worker
  version `7873fd13-0fe5-4824-adbd-cdac51e56508` serves 100% traffic; live
  hashes are `index-CRk2l8je.js` / `index-DX6_Phzn.css`, identical to the local
  `build-production`. The previous 100% version
  `988705ba-80d4-47f3-bf23-aa4a842a360e` is retained for rollback.
- Verification: `GET / /shop /cart /checkout /admin` → 200, unknown route →
  404, bad-Origin `POST /api/orders` → 403; `X-Robots-Tag: noindex, nofollow,
  noarchive` and CSP unchanged; `robots.txt`/`sitemap.xml` still name the
  temporary workers.dev origin; the live bundle contains the free-shipping copy.
- Caveats: the agent did not click through production in a browser (no image
  input), so the bar's visual quality needs an owner glance; the admin Save
  cursor is verified by test/source only because `/admin` needs credentials.
  The 320/375/768/1440 matrix was verified locally earlier in the day.
- Status: **READY** for this code-only release, with the temporary workers.dev
  URL and full HTTP-level noindex unchanged. Rollback command:
  `npx wrangler rollback 988705ba-80d4-47f3-bf23-aa4a842a360e --config wrangler.production.toml`.

### 13.23 Branded shipping ticker + smaller phone bag (2026-12-01, owner-approved)

- Approved scope (owner, 2026-12-01): commit and push the working tree to
  `main`, then deploy to Worker `zashm`. Code only — no `noindex` removal,
  indexing, domain/DNS/Route/Zone, secret/env, SQL, Supabase setting or
  production data change was approved or made. The temporary canonical origin
  remains `https://zashm.za-shm.workers.dev`.
- Commits: `e210c49` (branded home ticker, compact phone bag, phone drawer
  tightening, product-page bar removal) and `c1c2f04` (CSP-safe CSS delivery).
  Pushed `818eb86..e210c49` then `e210c49..c1c2f04` to `origin/main`.
- Storefront result: a home-only marquee at the very top of the fixed header
  repeats `FREE SHIPPING ON ORDERS OVER 2,500 EGP` followed by a serif `ZASHM`
  mark framed by diamond-tipped gold hairlines. Two identical groups and a
  `-50%` translate make a seamless 48s loop; hover/focus pauses it and
  `prefers-reduced-motion` leaves one static line. The bag/checkout/mini-bag
  keep the compact bar, phones drop its second line, and the product page has
  no bar. The `2,500` rule is still server-authoritative in `api/_lib.js`.
- Production-only defect found after `e210c49`: the marquee and drawer CSS were
  injected with React `<style>` elements, which the deployed CSP
  (`style-src-elem 'self'`) refuses. The live browser logged a CSP violation
  and fell back to unstyled markup. `c1c2f04` moves those rules into
  `scripts/lib/css-original.css`, regenerates the checksummed
  `src/index.css` with `npm run css:split`, and adds regressions that fail if
  an inline `<style>` returns. No CSP directive was weakened.
- Gates for `e210c49`: CI run `46657409918` `completed/success`;
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4566 assertions / 0 failed;
  `npm run build` → `READY TO DEPLOY`.
- Gates for `c1c2f04`: CI run `46659067658` `completed/success`;
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4568 assertions / 0 failed
  (SQL suite actually ran on a temporary PostgreSQL 17 cluster); focused
  `test-free-shipping` 50/0 and `test-ux-fixes` 117/0; `npm audit --omit=dev
  --audit-level=high` → 0 vulnerabilities; `npm run build` → `READY TO DEPLOY`;
  `npm run gate:production` → 0 problems and deployable artifact;
  `npm run verify:production` → 0 problems with the approved temporary-origin
  flags; bundle scan → 0 inline `<style>`, 0 marker/placeholder hits; Wrangler
  dry-run clean with unchanged bindings.
- Deployments: `e210c49` was tag `release-e210c49-branded-ticker`, version
  `1fed8623-9c34-4382-8632-2e7cd9a8ad62`. The current 100% deployment is
  `c1c2f04`, tag `release-c1c2f04-csp-css`, message
  `c1c2f04: load ticker and bag CSS from the CSP-safe external sheet`, version
  `3cfd00be-36ec-4df6-b0d3-6f25b2fe43a2`. Live hashes are
  `index-Bmc3StbA.js` / `index-BAPPAaim.css`, matching local
  `build-production`. Cloudflare edge cache briefly served the prior root
  document; a cache-busting query resolved to the new hashes.
- Verification: `GET / /shop /cart /checkout /admin /track /robots.txt
  /sitemap.xml` → 200, unknown route → 404, bad-Origin `POST /api/orders` →
  403, `X-Robots-Tag` and CSP unchanged. A live browser check with a
  cache-busting query found 10 `ZASHM` marks, Cormorant Garamond wordmark,
  gold diamond borders, a running 48s loop, a drawer that opens, and **zero**
  console errors (the prior CSP violation is gone). Local browser checks at
  320/375/768/1440 confirmed ticker top `0`, no horizontal overflow, drawer
  widths `275/323/360/360px`, 44px bag quantity/remove controls, and no
  product-page bar.
- Rollback: immediate previous version
  `1fed8623-9c34-4382-8632-2e7cd9a8ad62` (`release-e210c49-branded-ticker`),
  but it still has the CSP-blocked inline ticker CSS. The last pre-refinement
  version with the original free-shipping bar is
  `7873fd13-0fe5-4824-adbd-cdac51e56508` (`release-94111f9-free-shipping`).
  Rollback commands:
  `npx wrangler rollback 1fed8623-9c34-4382-8632-2e7cd9a8ad62 --config wrangler.production.toml`
  or
  `npx wrangler rollback 7873fd13-0fe5-4824-adbd-cdac51e56508 --config wrangler.production.toml`.
- Caveats: visual taste still needs an owner glance; the agent verified computed
  styles and absence of errors, not aesthetics. `/admin` was not clicked
  through in production because it needs credentials. No Supabase, DNS, secret
  or database change was made.
- Status: **READY** for this code-only fix, with the temporary workers.dev URL
  and full HTTP-level noindex unchanged.

### 13.24 Free shipping above the bag items (2026-12-01, owner-approved)

- Approved scope (owner, 2026-12-01): move the free-shipping element in the bag
  above the items instead of below them, then commit, push and deploy. Code
  only — no `noindex` removal, indexing, domain/DNS/Route/Zone, secret/env,
  SQL, Supabase setting or production data change was approved or made.
- Commit: `6b6aef8` (`fix: move free shipping above bag items`), pushed to
  `origin/main`. The bag page renders the compact bar as the first block inside
  `.bag-lines` (above the item list, never inside `.bag-summary`); the mini-bag
  drawer renders it between `.cart-drawer-head` and `.cart-drawer-body` (above
  the items, not in the footer). Checkout is unchanged. The `EGP 2,500`
  threshold is still server-authoritative in `api/_lib.js`; the bar remains
  presentational only.
- Tests: `scripts/test-free-shipping.mjs` gained two ordering regressions that
  fail if the bar drifts back into the summary or the drawer footer.
- Gates: CI run `46737981476` `completed/success`;
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4570 assertions / 0 failed
  (SQL suite actually ran on a temporary PostgreSQL 17 cluster); focused
  `test-free-shipping` 52/0 and `test-ux-fixes` 117/0; `npm run build` →
  `READY TO DEPLOY`; `npm run gate:production` → 0 problems and deployable
  artifact; `npm run verify:production` → 0 problems with the approved
  temporary-origin flags; bundle scan → 0 inline `<style>`, 0
  marker/placeholder hits; Wrangler dry-run clean with unchanged bindings.
- Deployment: tag `release-6b6aef8-bag-shipping-top`, message
  `6b6aef8: show free shipping above bag items`, 100% version
  `657f451c-156f-4d84-a110-f1423847e03b`. Live hashes are
  `index-D4fDwnLE.js` / `index-BAPPAaim.css` (CSS unchanged).
- Verification: `GET / /shop /cart /checkout /admin /track /robots.txt
  /sitemap.xml` → 200, unknown route → 404, bad-Origin `POST /api/orders` →
  403, `X-Robots-Tag` and CSP unchanged. Local browser checks at 320/375/768/1440
  found the bar above the first bag line with no horizontal overflow and no
  console errors. Live production check after the deploy: `/cart` bar bottom
  `318px` above the first item at `370px` and no bar in `.bag-summary`; the
  opened mini-bag drawer bar bottom `151px` above the first item at `169px`,
  not in the footer, 360px wide, no overflow, zero console errors.
- Rollback: previous 100% version
  `3cfd00be-36ec-4df6-b0d3-6f25b2fe43a2` (`release-c1c2f04-csp-css`) or the
  pre-refinement
  `7873fd13-0fe5-4824-adbd-cdac51e56508` (`release-94111f9-free-shipping`):
  `npx wrangler rollback 3cfd00be-36ec-4df6-b0d3-6f25b2fe43a2 --config wrangler.production.toml`
  or
  `npx wrangler rollback 7873fd13-0fe5-4824-adbd-cdac51e56508 --config wrangler.production.toml`.
- Status: **READY**, temporary workers.dev URL and full HTTP-level noindex
  unchanged.

### 13.25 EGP amount format — currency after the number (2026-12-01, owner-approved)

- Owner decision (2026-12-01): every displayed amount reads `<number> EGP`
  instead of `EGP <number>`. Commit `3953f98` (`fix: show EGP after the amount
  everywhere`), pushed to `origin/main`.
- Scope: storefront (cards, product page, bag, mini-bag, checkout, order
  invoice, tracking), admin (orders, products, coupons, CSV import, KPI and
  chart formatters), the prerendered product `<noscript>` price, and every
  order message (`moneyEGP` in `api/_lib.js`, the WhatsApp prefill builder and
  the client outage fallback in `src/lib/resilience.js`). Unit labels such as
  `Price (EGP)` and `Sales (EGP)` are labels, not amounts, and stay unchanged.
- Product page price: the small `EGP` element now follows the number, so
  `.product-price-currency` uses `margin-left: 7px` instead of `margin-right`
  in `scripts/lib/css-original.css`, regenerated with `npm run css:split`
  (checksums updated).
- Tests updated to the new format: `test-notifications`, `test-order-edit`,
  `test-order-outage`, `test-order-pricing`, `test-resilience`,
  `test-free-shipping`, `test-analytics` (fmtEGP) and the `test-ux-fixes`
  checkout-ordering assertion. No money value, threshold or server rule
  changed — presentation only.
- Gates: CI run `46741966546` `completed/success`;
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4570 assertions / 0 failed
  (SQL suite actually ran on a temporary PostgreSQL 17 cluster);
  `npm run build` → `READY TO DEPLOY`; `npm run gate:production` → 0 problems
  and deployable artifact; `npm run verify:production` → 0 problems with the
  approved temporary-origin flags; bundle scan → 0 inline `<style>`, 0
  `EGP <digit>` prefix strings in the shipped JS, 0 marker/placeholder hits;
  Wrangler dry-run clean with unchanged bindings.
- Deployment: tag `release-3953f98-egp-suffix`, message
  `3953f98: show EGP after the amount`, 100% version
  `b337e154-ec3f-4a26-8740-72fca6703cef`. Live hashes are
  `index-CfPLt9A1.js` / `index-BAPPAaim.css` (CSS unchanged), matching local
  `build-production`.
- Verification: `GET / /shop /cart /checkout /admin /track /robots.txt
  /sitemap.xml` → 200, unknown route → 404, bad-Origin `POST /api/orders` →
  403, `X-Robots-Tag` and CSP unchanged. A live browser check found the ticker
  at `2,500 EGP`, cards at `1,300 EGP`, the product page at `1,300 EGP` with
  the `EGP` chip 7px after the number, bag/checkout/mini-bag totals at
  `2,600 EGP`, **zero** `EGP <digit>` leftovers in the rendered DOM, no
  horizontal overflow and no console errors. Local dev-server checks covered
  the same screens before the deploy; `/admin` was not clicked through in
  production because it needs credentials (the admin formatters are covered by
  `test-analytics`).
- Rollback: previous version
  `657f451c-156f-4d84-a110-f1423847e03b` (`release-6b6aef8-bag-shipping-top`)
  or the pre-refinement
  `7873fd13-0fe5-4824-adbd-cdac51e56508` (`release-94111f9-free-shipping`):
  `npx wrangler rollback 657f451c-156f-4d84-a110-f1423847e03b --config wrangler.production.toml`
  or
  `npx wrangler rollback 7873fd13-0fe5-4824-adbd-cdac51e56508 --config wrangler.production.toml`.
- Status: **READY**, temporary workers.dev URL and full HTTP-level noindex
  unchanged.

### 13.26 Phone bag: narrower page, bigger line price (2026-12-01, owner-approved)

- Owner request: on a phone, reduce the width of the Shopping Bag page and
  enlarge the price written next to the piece of the bag ("السعر صغير").
- Scope: CSS only, inside the existing `@media (max-width: 768px)` bag block:
  - `.bag-shell` side padding pinned to 24px (it used to fall to the 16px floor
    of `clamp(16px, 4vw, 24px)` on phones), so at 375px the bag content is
    319px instead of 335px and at 320px it is 264px.
  - `.bag-line-price` 13px → 16px, with `margin-left: auto` so it stays
    right-aligned when it has to wrap.
  - `.bag-line-foot { gap: 8px }` and `.bag-qty span { min-width: 24px }` so the
    bigger price still sits on the quantity row at 375/390/414px. The 44px
    quantity and remove targets are unchanged.
- Files: `scripts/lib/css-original.css` (source of truth) and its
  `scripts/lib/css-order.json` checksum, regenerated into `src/index.css` with
  `npm run css:split`; two regression assertions in
  `scripts/test-free-shipping.mjs`. No markup, API, data, money rule or
  desktop/tablet layout changed — the desktop bag, the mini bag and checkout
  keep their previous sizes.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4572 assertions /
  0 failed (SQL suite actually ran); `npm run build` → `READY TO DEPLOY`;
  `npm run gate:production` → 0 problems; `npm run verify:production` →
  0 problems with the approved temporary-origin flags; CI run `46746875440`
  `completed/success`.
- Deployment: tag `release-e103e58-phone-bag`, message
  `e103e58: narrow the phone bag and enlarge its line price`, 100% version
  `1d06914f-40d6-48dd-822b-a2ab964f32b0`. Live assets are
  `index-BxXhI-oi.css` / `index-Dp4MCJup.js`, byte-identical to the local
  `build-production` artifact that was measured.
- Verification: the built artifact was measured at 320/360/375/390/414/768 —
  shell padding 24px, bag line 319px at 375, price 16px, no horizontal
  overflow at any width; the price stays on the quantity row from 390px up and
  right-aligns on its own line at 360/320. Checkout at 375 keeps its earlier
  geometry. Live (after deploy): `/ /shop /cart /checkout /admin /track
  /robots.txt /sitemap.xml` → 200, unknown route → 404, bad-Origin
  `POST /api/orders` → 403, `X-Robots-Tag` unchanged, the served CSS carries
  all four rules, the cart renders with `2,600 EGP`, the desktop price stays
  14px, and the console is clean.
- Rollback: this replaced `12ad3a10-0e51-4c13-95d9-6a4f915629ea` (an
  intermediate build of the same change without the row-spacing tweak) and,
  before that, the EGP-format release
  `b337e154-ec3f-4a26-8740-72fca6703cef`:
  `npx wrangler rollback b337e154-ec3f-4a26-8740-72fca6703cef --config wrangler.production.toml`.
- Status: **READY**, temporary workers.dev URL and full HTTP-level noindex
  unchanged.

### 13.27 Phone bag panel: compact side sheet, bigger piece price (2026-12-01, owner-approved)

- Owner clarification after §13.26: "the bag on the phone" is the side panel
  that opens from the Bag button (the mini bag), not only the `/cart` page —
  it still covered almost the whole screen and its piece price was 13px.
- Scope: CSS only, phone rules (`@media (max-width: 768px)` and
  `(max-width: 420px)`), generated from `scripts/lib/css-original.css`:
  - `.cart-drawer { width: clamp(276px, 79vw, 330px) !important; }` replaces
    the old `min(86vw, 340px)` ≤380px override, so the panel is 296px at
    375px and 308px at 390px (was 322px / 320px) and a wider strip of the
    storefront stays visible behind the scrim. The 276px floor leaves room
    for the two 44px controls even at 320px.
  - `.cart-drawer-price` 13px → 16px in the phone block (the ≤380px 12px
    price override was removed so it does not shrink again on small phones).
  - `.cart-drawer-thumb` 92x112 → 88x108 at ≤420px so the larger price and
    the 44px quantity/remove buttons still fit one row inside the narrower
    panel. At ≤360px the existing 72x92 frame is unchanged.
  - The inline `width: min(82vw, 360px)` in `src/components/shop/CartDrawer.js`
    is untouched and still governs desktop/tablet.
- Files: `scripts/lib/css-original.css` + `scripts/lib/css-order.json`
  checksum, regenerated into `src/index.css` with `npm run css:split`;
  regression assertions in `scripts/test-free-shipping.mjs` and
  `scripts/test-ux-fixes.mjs` updated for the new width/price/thumb values.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4574 assertions /
  0 failed (SQL suite actually ran, e2e included); `npm run build` →
  `READY TO DEPLOY`; `npm run gate:production` → 0 problems. CI run
  `46749954909` `completed/success`.
- Deployment: tag `release-6465414-phone-drawer`, message
  `6465414: shrink the phone bag drawer and enlarge its line price`, 100%
  version `d5a2c40e-64ae-493e-8694-bff312635e7c`. Live assets are
  `index-CZ0Fz39_.css` / `index-DXgy5A5c.js`, byte-identical to the local
  `build-production` artifact that was measured.
- Verification on the built artifact: 320/360/375/390/414 → panel 276/284/
  296/308/327px, piece price 16px, thumbnail 88x117 (72x116 below 380px),
  controls fit the info column at every width, 44px quantity button, no
  drawer or document horizontal overflow. Live in headless Chrome on a 390px
  mobile viewport (add-to-bag through the UI, then open the panel): panel
  308px with 82px of storefront visible, price `1,300 EGP` at 16px, thumb
  88x117, no overflow, no console errors; live `/cart` still 24px insets and
  16px line price. HTTP: all public routes 200, unknown route 404,
  bad-Origin `POST /api/orders` 403, `X-Robots-Tag` unchanged, served CSS
  carries `cart-drawer{width:clamp(276px,79vw,330px)!important}`,
  `cart-drawer-price{font-size:16px}` and
  `cart-drawer-thumb{width:88px;min-height:108px}`.
- Rollback: this replaced `1d06914f-40d6-48dd-822b-a2ab964f32b0`
  (the §13.26 bag-page release):
  `npx wrangler rollback 1d06914f-40d6-48dd-822b-a2ab964f32b0 --config wrangler.production.toml`.
- Status: **READY**, temporary workers.dev URL and full HTTP-level noindex
  unchanged.

### 13.28 Free shipping is named, not hidden (2026-12-02, owner-approved)

- Owner request: when an order reaches the EGP 2,500 free-shipping threshold,
  the confirmation message sent to Telegram must say shipping is free, and the
  customer's tracking page must show it too — the free row must not disappear.
- Server (`api/_lib.js`, `buildOrderTelegramMessage`): the `💰 ملخص الحساب`
  block now renders `• الشحن: مجاني 🎉` when the order has a city and its
  subtotal is at or above `FREE_SHIPPING_THRESHOLD`; a real charge still prints
  `• الشحن: 65 EGP` / `100 EGP`, and a zero figure without a city or a real
  subtotal stays omitted (no invented promise). The same builder feeds the
  Telegram message, the `?wa=1` WhatsApp hand-off and the pending-order alert,
  so all three stay byte-identical.
- Tracking page (`src/pages/TrackOrder.js`): the Shipping row is rendered
  whenever the order has a city and a subtotal, and shows `Free shipping` in
  brand gold when the stored totals carry no shipping amount; a charged order
  keeps its `65 EGP` / `100 EGP` value. No stored data changes.
- Order confirmation invoice (`src/pages/CartPage.js`): the same rule — a
  `Free shipping` row in gold instead of a missing row.
- Styling: `.track-free-shipping` and `.order-invoice-totals .is-free-shipping`
  added to `scripts/lib/css-original.css` and regenerated into `src/index.css`
  with `npm run css:split`; the selector `span.track-free-shipping` is used so
  it beats `.track-total-row > span:last-child`.
- Tests: `test-notifications` gained `[2c]` (derived threshold, stored zero,
  below-threshold charge, no-city omission); `test-order-outage` now expects
  the named benefit at 2,500 instead of a dropped line; `test-free-shipping`
  asserts the tracking/invoice markup and gold styling; `test-e2e` tracks a
  free order (gold `Free shipping`) and a paid order (`65 EGP`, not gold).
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 51 suites / 4,585 assertions /
  0 failed (SQL suite actually ran, e2e included); `npm run build` →
  `READY TO DEPLOY`; `npm run gate:production` → 0 problems. CI run
  `46754731200` `completed/success`.
- Deployment: tag `release-b5427fe-free-shipping-message`, message
  `b5427fe: name free shipping in the confirmation message and tracking`,
  100% version `055e4886-e4b7-436b-9762-97bdb9cdb3bb`. Live assets
  `index-D9O9U-zc.css` / `index-DJDAUhij.js` are byte-identical (sha256) to the
  local `build-production` artifact; the live CSS carries both gold rules and
  the live JS carries the tracking/invoice copy. A `wrangler deploy --dry-run`
  bundle from the same commit contains the threshold-guarded
  `الشحن: مجاني` branch, so the Worker ships the new message.
- Verification: all public routes → 200, unknown route → 404, bad-Origin
  `POST /api/orders` → 403, `/api/orders?track=…` with a bogus token →
  `{"found":false}`, `X-Robots-Tag` unchanged. Local e2e on the shipped bundle
  at a 390px mobile viewport proves the gold `Free shipping` row and the paid
  `65 EGP` row.
- Rollback: this replaced `d5a2c40e-64ae-493e-8694-bff312635e7c`
  (the §13.27 phone bag panel release):
  `npx wrangler rollback d5a2c40e-64ae-493e-8694-bff312635e7c --config wrangler.production.toml`.
- Status: **READY**, temporary workers.dev URL and full HTTP-level noindex
  unchanged.

### 13.29 Advance payment before preparation (2026-12-02, owner-approved)

> Superseded in part by §13.30: the storefront split was reverted (the website
> is plain cash on delivery again) and the customer message copy changed. The
> server rule, the status gate and the legacy-fee derivation below still apply.

- Owner decision: the customer must see, at the moment of ordering, that the
  order is prepared only after an advance payment. Shipping (65 / 100 EGP) is
  paid first; once shipping is free (subtotal >= 2,500 EGP) a 100 EGP
  confirmation deposit replaces it and is **deducted** from the total. The rest
  stays cash on delivery. Collection stays manual on **Vodafone Cash / InstaPay
  `01013380313`** with the receipt sent to the support WhatsApp — still no
  gateway, no webhook, no auto-confirmation, and no new database column.
- One rule, two mirrors. `advancePaymentSplit()` in `api/_lib.js` and the new
  `src/lib/payment.mjs` return `{ kind, dueNow, dueOnDelivery }` with
  `dueNow + dueOnDelivery === total`; the advance is never added on top.
  `kind` is `shipping` when the order carries a fee, `deposit` when shipping is
  free, `none` when there is no city or no real total. `dueNow` is clamped to
  the order total, so a large coupon cannot produce a negative balance, and the
  total is not rounded (a fractional total keeps an exact split).
  Constants: `CONFIRMATION_DEPOSIT = 100`, `ADVANCE_PAYMENT_NUMBER`,
  `ADVANCE_PAYMENT_METHODS`.
- Confirmation message (`api/_lib.js`, `buildOrderTelegramMessage`): a
  `💳 الدفع قبل التجهيز` block after the totals — amount now (shipping or
  deposit), the balance on delivery (only when > 0), the cash-in line, the
  receipt request, and the refund rule (not refunded on an unjustified refusal,
  fully refunded if the store cancels). The closing lines now ask for the
  transfer and the receipt, and still offer edits before paying. The same
  builder feeds Telegram and the `?wa=1` WhatsApp hand-off, so those two stay
  identical; the outage alert reuses it with `skipPayment: true`, so an order
  that was never stored never asks for money.
- One shipping figure, read back from the totals: `orders` has no shipping
  column, so `resolveShippingCost()` derives the fee from the authoritative
  `total = subtotal + shipping - discount` and uses the city table only as a
  fallback. An order created before free shipping shipped (2026-12-01) still
  carries 65 / 100 inside its total, so it is now named with that fee instead of
  being called free while a 100 EGP deposit is requested — the message and the
  tracking page quote the same amount. An explicit `shippingCost` still wins
  (fresh orders pass the server-computed fee).
- Only an order awaiting confirmation asks for money: the block renders for
  `Pending`, `Confirmed`, or an order whose status is not yet set (the
  just-placed message). A status-change re-send (`Processing` / `Shipped` /
  `Delivered` / `Cancelled`) keeps the ordinary confirmation closing line, so no
  shipped or closed order is ever asked to pay again. A missing city never
  requests an advance.
- Outage alert (`buildPendingOrderMessage`): passes `skipPayment: true` — an
  order the database never received never asks the customer for money.
- Checkout (`src/pages/CartPage.js`): the Shipping row reads
  `Shipping (in advance)` when a fee is charged, and a split under the total
  names the `Confirmation deposit (deducted)` (free-shipping orders) and the
  `Cash on delivery` balance. The payment section becomes `Advance payment +
  Cash on Delivery` and states the amount, the cash-in line and the balance,
  plus "We never ask for card details". No card form, no disabled row.
- Confirmation invoice (`src/pages/CartPage.js`): same split rows plus an
  `order-invoice-payment-note`; the eyebrow reads `Order received` because the
  order is stored as `Pending` until the team verifies the advance and confirms
  it.
- Tracking (`src/pages/TrackOrder.js`): the same split inside `.track-totals`,
  with the deposit row in brand gold, and a `track-payment-note` (amount,
  cash-in line, refund rule) only while the order is `Pending` / `Confirmed`.
  `Delivered` / `Cancelled` orders render no split at all — a closed sale must
  not read like money still owed — and the Shipping row only says
  `(in advance)` while the advance is outstanding. The pay-now note follows the
  advance itself, so a full discount that leaves only the shipping fee still
  tells the customer how to transfer it even though nothing remains on delivery.
- Styling: `.checkout-split`, `.checkout-payment-note`,
  `.order-invoice-totals .is-advance`, `.order-invoice-payment-note`,
  `.track-payment-note`, `.track-total-row.track-split-row` added to
  `scripts/lib/css-original.css` and regenerated with `npm run css:split`
  (1,505 rules / 1,513 declarations in, out and checksummed).
- Tests: new `scripts/test-advance-payment.mjs` (122 assertions: constants,
  server/browser parity over twelve inputs including legacy and fractional
  totals, clamping, message block, legacy fee recovery, status gating, outage
  suppression, storefront markup + CSS); `test-notifications` `[2b]`/`[2c]`
  expect the shipping advance and the deposit, `[2d]` proves a legacy fee inside
  the stored total is never called free, and `[2e]` proves only `Pending` /
  `Confirmed` re-sends ask for money; `test-order-outage` asserts the alert asks
  for nothing; `test-free-shipping`/`test-ux-fixes` track the new labels and the
  fee derivation; `test-e2e` drives `/track` for a Processing free order (deposit
  + `2,500 EGP` COD, no repeat prompt), a paid order (`Shipping (in advance)`
  `65 EGP`, `1,800 EGP` COD, no deposit), a Pending order (advance note with the
  number and method), a shipping-only order (full discount, `65 EGP` note with
  no split rows) and a Delivered order (no split, no note, plain Shipping
  row). 72 e2e assertions.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 52 suites / 4,727 assertions /
  0 failed (SQL suite actually ran, e2e included); `git diff --check` clean;
  production build with the workers.dev env pattern → `READY TO DEPLOY`
  (`build-production`, assets `index-C51Tu8Xd.css` / `index-PL52Y7Z0.js`);
  `npm run gate:production` → `READY: 0 problem(s)`; Wrangler
  `deploy --dry-run --config wrangler.production.toml` → 51 asset files,
  1183.31 KiB / gzip 217.47 KiB, unchanged bindings, and the generated
  `worker.js` contains `resolveShippingCost`, `statusAllowsAdvance`,
  `advancePaymentSplit`, `CONFIRMATION_DEPOSIT`, `01013380313`, the escaped
  `💳 الدفع قبل التجهيز` block and `skipPayment: true` for the outage alert;
  the lazy chunks contain `track-payment-note`, the shipping-only note
  (`refunded in full if we cancel it`) and `Advance + cash on delivery`.
- Docs: `docs/launch-returns-and-payments-playbook-ar.md` §3.2.1 now documents
  the payment block, and §4 marks the current implementation as manual
  Vodafone Cash / InstaPay collection, with the gateway + webhooks as the next
  stage — not a substitute.
- Released 2026-12-02 with owner approval: commit `f67197a` pushed to
  `origin/main`, Worker version `25d08278-14f9-4fdd-81de-6cd51cd11176`
  (tag `advance-payment`) at `https://zashm.za-shm.workers.dev`.
- Live verification after deploy: `/`, `/cart`, `/checkout`, `/track` → 200 and
  render; unknown path → 404; `POST /api/orders` with a bad Origin → 403;
  `X-Robots-Tag: noindex, nofollow, noarchive`, CSP/HSTS/nosniff present; `/`
  references `index-C51Tu8Xd.css` / `index-PL52Y7Z0.js`, and those files plus
  `TrackOrder-DgPehuoQ.js`, `CartPage-CuvI0Lgr.js`, `payment-CdCJjujr.js` and
  `HomePage-C_VYNiBn.js` are byte-identical (sha256) to `build-production`;
  the deployed chunks contain the tracking payment note, the shipping-only
  note, `Advance + cash on delivery` and `Pay the balance when the piece
  arrives.`.
- Status: **LIVE**. Rollback target is the §13.28 release
  `055e4886-e4b7-436b-9762-97bdb9cdb3bb`:
  `npx wrangler rollback 055e4886-e4b7-436b-9762-97bdb9cdb3bb --config wrangler.production.toml`.

### 13.30 Advance-payment message polish; website stays cash on delivery (2026-12-02)

- Owner revision of §13.29: the advance-payment wording is for the
  **Telegram/WhatsApp confirmation only**. The storefront goes back to plain
  **cash on delivery** — no Vodafone Cash / InstaPay instructions, no
  checkout/invoice/tracking split, no deposit note.
- Storefront reverted to the §13.28 state: `CartPage.js`, `TrackOrder.js` and
  `HomePage.js` restored; `src/lib/payment.mjs` deleted; the
  `.checkout-split*`, `.order-invoice-*`, `.track-split*` /
  `.track-payment-note` rules and their `src/index.css` output removed via
  `npm run css:split` (1,497 rules / 1,505 declarations).
- Customer message (`buildOrderTelegramMessage`): the payment block keeps the
  amount now, the delivery balance and the cash-in line, but the refund-policy
  line and the separate "حوّل المبلغ…" closing line are gone. The receipt
  instruction is now `• بعد التحويل ابعت صورة للدفع`, and the message ends on
  the edit offer
  `✏️ ولو حابب تعدل أي حاجة ف البينات أو تضيف منتج زيادة قولنا قبل شحن الأوردر وإحنا هنعدلها.`
  Status gating is unchanged: only `Pending`/`Confirmed`/just-placed asks.
- The refund rule (full refund if the store cancels, none on an unjustified
  refusal) stays an internal SOP rule in the playbook; it is no longer printed
  to the customer.
- Tests: `test-advance-payment.mjs` rewritten server-side (95 assertions:
  constants, split/clamping/legacy/fractional/null cases, new message copy,
  status gate, outage, and a guard that the website carries no cash-in or
  split wording); `test-notifications` exact fixtures and `[2b]` updated;
  `test-e2e` / `test-ux-fixes` reverted to the §13.28 storefront expectations.
- Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 52 suites / 4,683 assertions /
  0 failed (SQL suite ran, e2e included); `git diff --check` clean; production
  build (`build-production`) → `READY TO DEPLOY`, back to the §13.28 storefront
  assets `index-D9O9U-zc.css` / `index-DJDAUhij.js`; `gate:production` →
  `READY: 0 problem(s)`; Wrangler dry-run → 50 asset files, 1182.35 KiB /
  gzip 217.33 KiB; the generated `worker.js` contains
  `resolveShippingCost`, `statusAllowsAdvance`, `advancePaymentSplit`,
  `skipPayment: true`, the new `بعد التحويل ابعت صورة للدفع` and `ف البينات`
  copy, and no `غير مسترد` / `ابعت صورة الإيصال` line.
- Released 2026-12-02: commit `176086d` on `origin/main`; Worker version
  `3503280b-b758-4492-8852-bafaf6a64f3a` (tag `message-copy-revert`).
  Live checks: `/`, `/cart`, `/checkout`, `/track` → 200 and render; unknown
  path → 404; bad-Origin `POST /api/orders` → 403; `X-Robots-Tag` + CSP
  unchanged; `/` serves the reverted assets `index-D9O9U-zc.css` /
  `index-DJDAUhij.js`, byte-identical to `build-production`; the deployed
  `CartPage` / `TrackOrder` / `HomePage` chunks contain `Cash on delivery` and
  none of `Vodafone`, `InstaPay`, `track-payment-note` or `ADVANCE_PAYMENT`.
- Rollback target for this deploy is `25d08278-14f9-4fdd-81de-6cd51cd11176`:
  `npx wrangler rollback 25d08278-14f9-4fdd-81de-6cd51cd11176 --config wrangler.production.toml`
  (that version carries the storefront split, not the reverted message copy).

### 13.31 Launch hardening release: login lock, review photos, bounded orders (2026-12-02, owner-approved)

Owner-approved follow-up to the pre-launch audit. Scope excluded catalogue
data quality, inventory accuracy and domain acquisition. No production SQL,
no real order, no destructive test.

- `api/auth.js`: the per-account failed-login budget (12 failures / 15 min) is
  now a **hard `429`** lock instead of alert-only; it still sends one Telegram
  owner alert. Per-IP (20) and per-IP+email (5) budgets are unchanged, and a
  successful login clears the IP+email and account budgets.
- `api/admin/reviews.js`: rejecting a review clears `product_reviews."photoPath"`
  and deletes the public Storage object. Re-approving a rejected review no
  longer restores the photo; a failed delete logs without the path.
- `api/reviews.js`: review submission uses `rateLimitSharedStrict`.
- `api/admin/orders.js`: the unpaged (dashboard/analytics) response is bounded
  to `UNPAGED_ORDER_LIMIT = 500` and returns `truncated` / `limit`; it fetches
  501 rows to detect truncation. Paged callers are unchanged.
- `api/admin/users.js`, `api/admin/coupons.js`, `api/auth.js`: explicit column
  lists replace `select('*')` (no password hash or future internal column in a
  payload). Optional-column fallbacks are preserved.
- `src/lib/worker-runtime.mjs`: Worker env bindings are copied to
  `process.env` through `WORKER_ENV_KEYS`, not every string binding.
- `src/lib/seo.js`: an explicitly `noindex` page drops the public canonical; a
  global temporary shell noindex keeps the product canonical.
- Small mobile type raised in `scripts/lib/css-original.css` (buttons/labels/
  eyebrows/card meta) and regenerated with `npm run css:split` (1,497 rules /
  1,505 declarations).
- `config/catalogue-snapshot.json` refreshed to the live catalogue: one product
  `1796085669542921` (ZIP JACKET, 18 units), replacing deleted IDs.

Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → **5,131 assertions / 0 failed**
(SQL suite ran); `npm run build` → `READY TO DEPLOY`; `build-production` with
`ZASHM_TEMP_WORKERS_DEV=1` / `ZASHM_STOREFRONT_NOINDEX=1` →
`gate:production` `READY: 0 problem(s)` and `artifact:assert-deployable`
`READY TO DEPLOY`.

Released 2026-12-02: commits `81382a6`, `70cb188`, `108af5a` on `origin/main`;
Worker version `53ca6443-0d13-438a-b171-29682a6adbdb` (100%).
Live checks: `/`, `/shop`, `/product/1796085669542921`, `/cart`, `/checkout` →
200; unknown path → 404; unauthenticated `/api/admin/orders` → 401; bogus
`?track=` → `{"found":false}`; `X-Robots-Tag: noindex, nofollow, noarchive` and
CSP unchanged; live `index-CiHKTm9g.js` / `index-fFxzl65H.css` /
`ProductCard-sBe8qKek.js` byte-identical (sha256) to `build-production`;
product canonical + JSON-LD and the sitemap list the live product only.

Rollback target for this deploy is the prior message-copy version
`3503280b-b758-4492-8852-bafaf6a64f3a`:
`npx wrangler rollback 3503280b-b758-4492-8852-bafaf6a64f3a --config wrangler.production.toml`.
Pre-domain launch still requires removing `ZASHM_STOREFRONT_NOINDEX` /
`ZASHM_TEMP_WORKERS_DEV`, pointing `PUBLIC_BASE_URL`/`ALLOWED_ORIGINS` at the
final domain, adding uptime monitoring, confirming Supabase backups, and one
approved real test order.

Post-release database verification (2026-12-02, owner-run): the owner ran
`supabase/verify_launch_report.sql` (SELECT-only, single result set) in the
Supabase SQL Editor → **28/28 PASS, 0 failing/MISSING**. Confirmed live: RLS on
`products`, `users`, `orders`, `coupons`, `product_reviews`,
`zshm_rate_limits`, `zshm_deploy_flags` and `storage.objects`; no
anon/authenticated table or column grant on `users/orders/coupons/
product_reviews` or the base `products`; `products_public` active-only and free
of `reservedStock`; `products` bucket present/public (5 MB,
jpeg/png/webp/gif/avif) with no blanket public-listing policy; atomic
order/coupon/rate-limit functions present with pinned `search_path` and no
browser EXECUTE; last-admin + coupon-delete triggers enabled;
`users.session_version` and `product_reviews."photoPath"` present;
`reservedStock` zero on every product; at least one admin. Counts: 1 product
(1 active), 5 orders (0 cancelled), 1 coupon (1 active). No customer rows or
secrets were read. This closes the "no DB access" blocker for RLS/grants/view/
storage/functions/triggers. Still out of scope: live admin login and writes,
Supabase backups, and an external uptime monitor.

### 13.32 Real 404 for unknown products + a restyled mobile dock (2026-12-02, owner-approved)

Owner instruction: fix item 1 from the final audit (unknown `/product/:id`
URLs answered HTTP 200 with a “Product not found.” screen) and make the phone
bottom navigation look more premium, with better label typography. No
production SQL, no real order, no destructive test.

- Real 404 (`src/lib/product-exists.cjs`, `src/lib/worker-runtime.mjs`,
  `middleware.ts`): the existence check no longer runs only for crawler user
  agents. Every `/product/<id>` request verifies the id, and a confirmed miss
  (or a malformed id, or `/product/` itself) answers **404** with the shipped
  `public/404.html`, `X-Robots-Tag: noindex` and the normal security headers.
  The 404 decision is made before the SPA shell is served.
- Fast path, then the database (removed 2027-01-02, see §13.54): the build
  manifest `/prerendered-products.json` is now used only by the sitemap to
  know which ids have a static shell; every product request verifies
  `products_public` live before any shell is served.
- Caching and fail-open: `createProductExistenceCache` keeps a positive answer
  for 5 minutes, a confirmed miss for 1 minute, and an unknown answer for 10
  seconds; it shares one in-flight promise per id so a cold burst cannot fan
  out into one query per request, and the Worker shares one manifest read per
  isolate. A missing binding, timeout (2.5 s on the Worker/middleware, 8 s
  default in the helper) or database error returns `null`, which callers treat
  as “let the request continue” — a Supabase outage can never 404 a real
  product. `resetProductExistenceCache()` clears both maps for tests.
- Known stale-exists window (fixed 2027-01-02, see §13.54): the manifest
  fast path was removed so a product deleted or deactivated after the build no
  longer keeps serving its shell; the product route always asks
  `products_public` (still fail-open on an outage).
- Mobile dock (`scripts/lib/css-original.css` → `npm run css:split`): the
  capsule is 292px max with a hairline gold crown, a faint gloss and no item
  dividers, so it reads as one small piece of jewellery rather than a toolbar.
  Items are 48px tall (≥44px touch target) with 18px icons at 1.5 stroke, and
  the labels are the brand display serif (Cormorant Garamond) at 9.5px / 600 /
  1.15px tracking in uppercase, with a 10px gold under-rule and a soft glow on
  the active item. Inactive labels use `--text2` at 85% opacity so they clear
  4.5:1 on the smoked glass (measured 4.91:1 on the lighter surface; the active
  gold label and inactive icons measure 10.99:1) instead of the 3.5:1 the first
  pass produced. The existing keyboard hiding, swipe, plate geometry, badges and
  safe-area offsets are unchanged; the dock is still hidden on `/admin` and
  above 768px. Generator output: 1,499 atomic rules / 1,507 declarations
  (base 1,336).
- Tests: `test-routing` [3b] covers positive/negative/unknown TTLs, the
  in-flight dedupe and `clear()`; `test-cloudflare-worker` [10] covers shopper
  and crawler 404s, the shipped 404 page, the manifest hit, the manifest miss
  that reaches Supabase, one shared manifest read for concurrent cold views,
  malformed ids, negative/positive caching and the outage fail-open;
  `test-ux-fixes` asserts the new label typography and the opaque phone dock.
- Gates: `npm test` → **52 suites / 4,728 assertions / 0 failed** (the SQL suite
  ran on a temporary PostgreSQL 17 cluster); `npm run build` → `READY TO
  DEPLOY`; production `build-production` with the workers.dev env pattern →
  `gate:production` → `READY: 0 problem(s)`; `wrangler deploy --dry-run` clean;
  `git diff --check` clean.

Released 2026-12-02: commits `05253d7`, `dd042ef` on `origin/main`; Worker
version `aee1eab0-1187-41c0-b64e-9e9326be3d52` (100%). Live verification
(22/22 scripted checks + 49/49 Playwright dock checks at 320/375/414/768/1440):
`/`, `/shop`, `/cart`, `/checkout`, `/wishlist`, `/track` → 200;
`/product/1796085669542921` → 200; `/product/999999999`,
`/product/not-a-number`, `/product/`, `/product/999999999/extra` and
`/does-not-exist` → 404 serving the branded 404 page with `noindex` and the
CSP; the same 404 for a Googlebot user agent; `/api/admin/orders` → 401;
bogus `?track=` → `{"found":false}`; the live `index-BGPYUpk-.css`,
`index-D71E5Y7H.js`, `vendor-icons-DkUf85pg.js`,
`vendor-motion-pshD9z4O.js` and `vendor-react-B4YL4nqf.js` are sha256-identical
to `build-production`; the live dock shows the 10px caption and the active gold
rule. Immediately after deploy Cloudflare briefly served the previous version
(`/product/not-a-number` 200 for a few seconds); every check passed on the
re-run once the new version was consistent.

Rollback target for the original deploy was `53ca6443-0d13-438a-b171-29682a6adbdb`
(`npx wrangler rollback 53ca6443-0d13-438a-b171-29682a6adbdb --config wrangler.production.toml`).

Follow-up the same day (commit `7e7b0d5` on `origin/main`), after the owner
asked for a smaller dock and finer label face: Worker version
`75128422-dc42-4cf1-b312-fc31de5fa133` (100%). Live assets
`index-BBYKDUnu.css` and `index-u7WG9KRW.js` (plus the vendor bundles) are
sha256-identical to `build-production`; 22/22 scripted checks and 49/49
Playwright dock checks passed again (320/375/414/768/1440), and the contrast
probe measured 4.91:1 for inactive labels and 10.99:1 for the active label and
inactive icons. The rollback target for the current version is
`aee1eab0-1187-41c0-b64e-9e9326be3d52`:
`npx wrangler rollback aee1eab0-1187-41c0-b64e-9e9326be3d52 --config wrangler.production.toml`.
Still out of scope/latent: Vercel middleware runtime was not exercised live (the
Worker is the public origin), live admin writes, Supabase backups, external
uptime monitoring, and the domain-cutover env changes.

### 13.33 Slimmer moving free-shipping ticker (2026-12-02, owner-approved)

Owner request: make the moving free-shipping strip smaller, then push and
deploy. No production SQL, no real order, no destructive test.

- CSS only (`scripts/lib/css-original.css` → `npm run css:split`): the ticker
  band drops from 43–44px to **29.2px** with 6px vertical padding (was 12px),
  copy from `clamp(10.5px, 0.78vw, 12px)` to `clamp(9.5px, 0.62vw, 10.5px)`,
  tracking from 0.24em to 0.2em, the ZASHM mark from 12.5px to 10.5px, the
  diamond-tipped hairlines from 14px/4px to 11px/3px, and the separators to
  6px (5px at ≤380px). The homepage header therefore shrinks from 104px to
  **90px** on a phone and from 115px to **100px** on desktop; the 60/70px nav
  row is untouched.
- Behaviour preserved: five copies per group, two identical groups wider than
  the viewport (1,899–2,161px), the same 48s linear `-50%` loop with no seam,
  hover/focus pause, the decorative `aria-hidden` copies plus one static
  screen-reader sentence, and the reduced-motion fallback (now 7px/12px,
  single centred line, no animation, clone hidden).
- Tests: `test-free-shipping` [4] gained four regressions for the 6px band,
  the smaller copy clamp, the 10.5px brand mark and the slimmed
  reduced-motion fallback; the suite now passes 66/0.
- Gates: `npm test` → **52 suites / 4,732 assertions / 0 failed** (temporary
  PostgreSQL 17 SQL suite included); `npm run build` → `READY TO DEPLOY`;
  production `build-production` with the workers.dev env pattern →
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean;
  `git diff --check` clean. A Playwright pass at 320/375/414/768/1440 checked
  height, font size, equal loop groups, viewport coverage, animation and
  header height (35/35).

Released 2026-12-02: commit `ee10a3f` on `origin/main`; Worker version
`a4492a9b-a11c-4e1a-85f1-a80cac628574` (100%). Live assets
`index-DZi7fPXW.css` and `index-CnCfGnsh.js` (plus the vendor bundles) are
sha256-identical to `build-production`; the 22/22 scripted live checks still
pass (home/shop/cart/checkout/wishlist/track 200, unknown product 404, API
guards, CSP/robots), and the live ticker measures 29.2px at every width.
Rollback target for this version is
`75128422-dc42-4cf1-b312-fc31de5fa133`:
`npx wrangler rollback 75128422-dc42-4cf1-b312-fc31de5fa133 --config wrangler.production.toml`.
Still out of scope/latent: Vercel middleware runtime was not exercised live (the
Worker is the public origin), live admin writes, Supabase backups, external
uptime monitoring, and the domain-cutover env changes.

### 13.34 Find-my-size stays open until its X is pressed (2026-12-02, owner-approved)

Owner request: the size finder must not close when the shopper taps the page
behind it — only the X (or choosing a size on the result step) may dismiss it.

- `src/components/shop/SizeFinder.js`: the scrim no longer carries `onClick`, the
  dialog no longer stops a click, and the document Escape handler that closed
  the finder is gone (Escape already belongs to the size guide stacked above).
  The body scroll lock, the exact scroll restore, the focus trap, focus return
  to the trigger, the sticky topbar and the four-step flow are unchanged.
- Footer note in the source explains why: a stray tap must not throw away four
  answers mid-way.
- Tests: `test-fit` now asserts the X is the sole dismissal control, that no
  `onClick` sits on `.size-finder-overlay`, and that no Escape handler closes the
  finder. Suite passes 398/0. `test-ux-fixes` 117/0, `test-e2e` 55/0.
- Gates: `npm test` → **52 suites / 4,734 assertions / 0 failed** (temporary
  PostgreSQL 17 SQL suite included); `npm run build` → `READY TO DEPLOY`;
  production `build-production` with the workers.dev env pattern →
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean.
- Browser proof (local build, Playwright): desktop and phone both keep the
  dialog open on a corner/mid scrim tap and on Escape, the X closes it, the
  body unlocks, and the result step still closes and lands the recommended size
  on the product.

Released 2026-12-02: commit `d9566d8` on `origin/main`; Worker version
`bcff28c3-0655-4ff6-b524-b55d65b2c1b2` (100%). Live `index-qdT60OEe.js`
(plus the unchanged CSS and vendor bundles) is sha256-identical to
`build-production`, and the live product page keeps the finder open on a scrim
tap/Escape at 1280px. Rollback target for this version is
`a4492a9b-a11c-4e1a-85f1-a80cac628574`:
`npx wrangler rollback a4492a9b-a11c-4e1a-85f1-a80cac628574 --config wrangler.production.toml`.

### 13.35 Launch audit and its two accessibility fixes (2026-12-02, owner-approved)

Owner request: install skills for a complete pre-launch test of UI/UX,
frontend, backend, security, performance and resilience, then fix the two Low
findings and commit/push/deploy.

- Tooling (`5c2c0bb`): `.opencode/skills/launch-audit/` (skill + coverage
  matrix + load/resilience runbook + report template) and
  `scripts/audit/{smoke,load,browser}.mjs` plus `lib/cdp.mjs`. No dependency was
  added: the browser pass uses Node 22's global WebSocket and an installed
  Chrome/Chromium; the load probe uses `node:http(s)` and refuses non-localhost
  targets unless `ALLOW_REMOTE=1`. npm: `audit:smoke`, `audit:browser`,
  `audit:load`, `audit:launch`. The full report is
  `docs/launch-audit-2026-12-02.md`.
- Fix (`f342dd2`): decorative glyphs carry `aria-hidden="true"` (header
  search/wishlist/bag, empty bag and wishlist illustrations, shop filter,
  product wishlist, admin credential icons). The desktop footer wordmark and
  links gain `min-height: 24px` for WCAG 2.2 SC 2.5.8; the drawn underline stays
  centred and phone targets stay 44px. CSS regenerated with `npm run css:split`.
- Regression coverage: `test-storefront-a11y-seo-fixes` section [7] (12 new
  assertions, suite 79/0) and the header `aria-hidden` count in
  `test-final-hardening` (338/0).
- Gates: `npm test` → **52 suites / 4,746 assertions / 0 failed** (temporary
  PostgreSQL 17 SQL suite included); `npm run build` → `READY TO DEPLOY`;
  production `build-production` with the workers.dev env pattern →
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean.
- Audit results before the fix: live smoke **116/0**; browser matrix over
  320/375/414/768/1024/1440 **572/0** with only warnings (cold-start timings,
  small type by design, sub-44px desktop controls); load at 10×15s **41.2 rps,
  p95 412ms, 0 errors** and at 50×8s **~96 rps, p95 1,161ms, 0 errors**;
  CLS 0–0.002; warm LCP 252–544ms.

Released 2026-12-02: commit `f342dd2` on `origin/main` (tooling `5c2c0bb`);
Worker version `36016640-0021-4531-9528-e5f8c31d137c` (100%). Live
`index-gfPdvkw9.js` and `index-MZEMvcNF.css` are sha256-identical to
`build-production`; the live smoke still passes 116/0 and the full browser
matrix passes 572/0 with **zero unnamed images** and 24px footer targets at
1024/1440. Rollback target for this version is
`bcff28c3-0655-4ff6-b524-b55d65b2c1b2`:
`npx wrangler rollback bcff28c3-0655-4ff6-b524-b55d65b2c1b2 --config wrangler.production.toml`.
Still unverified: live admin writes, Supabase backup/restore, external
uptime/alerting, Vercel middleware runtime, real-device Safari/Firefox, and the
domain-cutover env/noindex changes.

### 13.36 Self-service admin game coupon pool (2026-12-25, owner-approved)

Owner request: dashboard section to generate ~50 game discount codes per period,
one different single-use code per winner, one percentage per batch, polished card
art; then commit, push and deploy. Owner also applied `supabase/rate_limit_storage.sql`
in the Supabase SQL Editor (`service_can_execute = true` verified) so
`rateLimitSharedStrict` / `rateLimitPeekShared` have a durable shared provider
without Upstash.

- No schema migration and no `GAME_REWARD_CODE` env var: game coupons are rows in
  `public.coupons` tagged `ZASHM_GAME:available:<batch>` /
  `ZASHM_GAME:assigned:<batch>`, `PLAYXXXXXXXX`, `usageLimit: 1`.
- Admin → Game Discounts (`src/pages/AdminApp.js`, `src/store.js`,
  `src/lib/auth.js`): percentage, 1–50 codes (default 50), dates, Replace/Add,
  stats, copy, pause/resume, safe delete. `/api/admin/game-coupons` mounts on
  `api/admin/coupons.js?__zshm_route=game` (Vercel) and directly in the Worker.
- `/api/game` (`api/_game.js`): HMAC visitor cookie + single-use play token,
  strict shared caps (12/IP/15m, 3/visitor/24h, 1/token), CAS claim from the pool.
- Six gold-on-onyx SVG illustrations (`src/components/shop/GameCardArt.js`) for
  the 12-card Match & Unlock drawer on product pages.
- Gates: `npm test` → **16 SQL suites actually ran, 0 skipped / 0 failed**
  (`game-api 59/0`, `game-coupons 254/0`, `memory-game 20/0`,
  `cloudflare-worker 244/0`); `npm run build` and deployable `build-production`
  → `READY TO DEPLOY`; `gate:production` → `READY: 0 problem(s)`;
  `wrangler deploy --dry-run` clean. Browser: gameplay 11/0 (distinct codes,
  SVG art, Play again timer, focus trap), admin UI 6/0, drawer viewports 20/0,
  storefront matrix 383/0 with 38 warnings.
- Released: commit `8a8f47d` pushed to `origin/fix/mobile-ux-a11y-audit`;
  Worker version `7d57b2c9-9699-4e9a-90f4-f53b1517d9fd` (100%).
  Live `index-C0XOseiK.js` and `AdminApp-CwtTaYzu.js` are sha256-identical to
  `build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow, noarchive`
  preserved; `/api/game` OPTIONS 204 and start 200 (`rewardAvailable: false` until
  the owner generates the first batch); `/api/admin/game-coupons` unauth 401;
  `/api/presence` 404. Rollback target for this version is
  `ef321f63-5c0e-4232-b690-fe07ecb6788b`:
  `npx wrangler rollback ef321f63-5c0e-4232-b690-fe07ecb6788b --config wrangler.production.toml`.
- Note: `main` remains behind this branch; CI only triggers on `main`, so all
  gates were run locally before release. Owner still needs to generate the first
  batch in Admin → Game Discounts.

### 13.37 Game Start button fix and Add-by-default batches (2026-12-25, owner-approved)

Owner report: pressing Start / Shuffle did not visibly start the game, and
request that previously generated ready codes remain active when new batches are
created.

- `src/components/shop/MemoryDiscountGame.js`: the idle Start / Shuffle button
  now calls `playAgain` (shuffle + immediate 30s timer + fresh `/api/game` start
  token) instead of `resetBoard(false)`; idle hint updated to "Press Start /
  Shuffle to begin". Card-tap-to-begin remains as a fallback.
- `api/admin/_game-coupons.js` and `src/pages/AdminApp.js`: batch mode now
  defaults to `add` ("Keep old codes active (Add)"), so old ready codes stay
  active and are handed out alongside new codes up to the 100-ready cap.
  `replace` ("Pause old ready codes") is an explicit choice and never deletes rows.
- Regression coverage: `test-memory-game` 23/0 (Start starts timer immediately,
  idle hint), `test-game-coupons` 257/0 (default Add keeps old rows active,
  explicit Replace pauses without deleting, 100-code cap), `game-play` 11/0,
  `start-fix` 3/0, `admin-game-ui` 8/0 (old 50 + new 50 = 100 ready).
- Gates: `npm test` → 16 SQL suites actually ran, 0 skipped / 0 failed;
  `npm run build` + deployable `build-production` → `READY TO DEPLOY`;
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean.

Released 2026-12-25: commit `29356e3` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `ab937772-4591-4b9e-9963-11d28d87850c` (100%). Live
`index-BzNcVu5C.js` and `AdminApp-BQScNwQ0.js` are sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow, noarchive`
preserved; `/api/game` OPTIONS 204; `/api/admin/game-coupons` unauth 401; live
browser check confirms Start / Shuffle immediately starts the 30s countdown
(3/0). Rollback target for this version is
`7d57b2c9-9699-4e9a-90f4-f53b1517d9fd`:
`npx wrangler rollback 7d57b2c9-9699-4e9a-90f4-f53b1517d9fd --config wrangler.production.toml`.

### 13.38 Start-only 3‑2‑1 launch and harder Match & Unlock (2026-12-25, owner-approved)

Owner request: cards must not start the game on tap — only the Start control
starts it, with a 3‑2‑1 countdown; smaller/prettier card art; more exciting and
harder gameplay; then commit, push and deploy.

- `src/components/shop/MemoryDiscountGame.js`:
  - `cardsDisabled` now requires `status === 'playing'` and a valid server
    play token; tapping a card while idle does nothing.
  - `playAgain` (Start / Shuffle and Play again) fetches a fresh `/api/game`
    start token and runs `launchCountdown` (3 → 2 → 1, 800ms per beat with
    gold "GET READY" overlay) before `resetBoard(true)` starts the 30s clock.
  - Harder/exciting play: mismatches cost 2s with a visible `−2s` flash,
    flip-back shortened from 650ms to 420ms, moves + streak HUD, gold progress
    bar, pulsing urgent timer ≤10s, match glow and an `UNLOCKED in Xs · Y moves`
    win banner.
- `src/components/shop/GameCardArt.js`: artwork scaled to 0.75 inside a smaller
  halo, refined diamond-framed monogram card back.
- Regression coverage: `test-memory-game` 26/0, `test-game-api` 59/0,
  `game-countdown` 12/0 (idle lock, 3‑2‑1, no clock during countdown, −2s
  penalty, win banner), `game-play` 11/0, `drawer-viewports` 20/0.
- Gates: `npm test` → 16 SQL suites actually ran, 0 skipped / 0 failed;
  `npm run build` and deployable `build-production` → `READY TO DEPLOY`;
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean.

Released 2026-12-25: commit `787b274` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `cb3f0f70-ffab-46dd-b491-b0fcaf967c1e` (100%). Live
`index-D2dynz-0.js`, `ProductPage-71FLoZwb.js` and `AdminApp-B58nHVoU.js` are
sha256-identical to `build-production`; live smoke 116/0;
`X-Robots-Tag: noindex, nofollow, noarchive` preserved; `/api/game` OPTIONS 204;
`/api/admin/game-coupons` unauth 401; live browser check 12/0 (Start-only lock,
3‑2‑1 countdown, −2s mismatch penalty, win banner, no exceptions). Rollback
target for this version is `ab937772-4591-4b9e-9963-11d28d87850c`:
`npx wrangler rollback ab937772-4591-4b9e-9963-11d28d87850c --config wrangler.production.toml`.

### 13.39 Calmer 3‑2‑1 countdown (2026-12-25, owner-approved)

Owner feedback: the previous 3‑2‑1 countdown felt jumpy/heavy; requested a
calmer, simpler animation, then commit/push/deploy.

- `src/components/shop/MemoryDiscountGame.js`: replaced the scale-in / scale-out
  AnimatePresence loop and blurred dark scrim with a single gentle opacity fade
  (0 → 1 in 300ms, no scale, no exit bounce, no blur), 950ms per beat, smaller
  44px regular-weight gold numeral and a softer 0.62 backdrop.
- `scripts/test-memory-game.mjs`: asserts the calm fade contract (27/0);
  `game-countdown` 12/0; `npm test` 16 SQL suites actually ran, 0 skipped / 0
  failed; `build` + `gate:production` + `wrangler deploy --dry-run` clean.

Released 2026-12-25: commit `c339d0c` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `8852da28-9cd6-4467-9717-1b2bfa53ed95` (100%). Live
`index-225V3oLb.js` and `ProductPage-cL2YWASF.js` are sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved; live browser countdown check 12/0. Rollback target for
this version is `cb3f0f70-ffab-46dd-b491-b0fcaf967c1e`:
`npx wrangler rollback cb3f0f70-ffab-46dd-b491-b0fcaf967c1e --config wrangler.production.toml`.

### 13.40 Gift-box reveal, 35-second faster game and luxury polish (2026-12-25, owner-approved)

Owner request: 35-second timer, faster/lighter play, less text, a gift box that
the winner taps to open and reveals the code plus the discount percentage in
Arabic, and a much more polished look from start to finish; then
commit/push/deploy.

- `api/_game.js`: `claimFromPool()` now returns `{ code, percentage }` from the
  redeemed coupon's `value`/`discountValue`, and `/api/game` reward responds
  `{ code, percentage }` (additive, backwards-compatible field).
- `src/components/shop/GameCardArt.js`: added `GiftBoxArt` (gold-on-onyx box,
  ribbon, bow, sparkles, lifting lid).
- `src/components/shop/MemoryDiscountGame.js`:
  - `TOTAL_TIME = 35`, `COUNTDOWN_BEAT_MS = 700`, `FLIP_BACK_MS = 360`;
    Start-only 3‑2‑1 calm fade and 2s mismatch penalty preserved.
  - Shortened copy throughout (compact Start/Again control, slim stat pills,
    single-line idle/lost hints, no long intro/disclaimers).
  - Framed gold-lit "vault" with corner hairlines, slim progress bar, hover
    lift on cards, urgent timer pulse, and a win stage with a tappable gift box
    (`Open your gift`) that opens to `خصم X%` + code + Copy.
- Regression coverage: `test-memory-game` 31/0, `test-game-api` 60/0
  (percentage returned), `game-countdown` 13/0, `game-play` 9/0,
  `drawer-viewports` 20/0, `gift-viewports` 3/0 (320/375/1440).
- Gates: `npm test` → 16 SQL suites actually ran, 0 skipped / 0 failed;
  `npm run build` and deployable `build-production` → `READY TO DEPLOY`;
  `gate:production` → `READY`; `wrangler deploy --dry-run` clean.

Released 2026-12-25: commit `cde418e` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `57d9b272-4a64-45f8-b6ec-519458188643` (100%). Live
`index-CjYz3LeL.js` and `ProductPage-rj9hkFdC.js` are sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved; `/api/game` OPTIONS 204; live browser check 13/0 includes
the gift-box tap reveal with server-provided Arabic discount percentage and
unique code. Rollback target for this version is
`8852da28-9cd6-4467-9717-1b2bfa53ed95`:
`npx wrangler rollback 8852da28-9cd6-4467-9717-1b2bfa53ed95 --config wrangler.production.toml`.

### 13.41 One active game reward per visitor (anti-pool-farming, 2026-12-26, owner-approved)

Owner request: a shopper who wins must be able to play only once per order so
repeated play cannot drain the game coupon pool with unused codes.

- `api/_game-pool.js`: `parsePoolDescription` accepts an optional
  `:<visitorHash>` suffix on `ZASHM_GAME:assigned:<batch>` (12 hex chars);
  added `assignedDescription(batch, visitorHash)`. Legacy assigned tags remain
  valid and parse with `visitorHash: null`.
- `api/_game.js`:
  - Claimed coupons are now tagged `ZASHM_GAME:assigned:<batch>:<visitorHash>`
    (12-char SHA-256 prefix of `game-visitor:<visitorId>`; no raw visitor id
    stored in the database).
  - `findActiveAssignedReward(visitorId)` checks for an active, unexpired,
    unused (`usageCount = 0`) assigned reward bound to that visitor.
  - `/api/game start` returns `rewardLocked: true` and the existing
    `activeReward: { code, percentage }` with no play token when a reward is
    already active; otherwise `rewardLocked: false` plus the signed token.
  - `/api/game reward` returns the existing reward (`alreadyClaimed: true`)
    instead of issuing another one while the visitor has an active code; if
    a concurrent tab wins the race, it also returns the visitor's code.
  - Once the code is used in a successful order (`usageCount > 0`) or becomes
    inactive/expired, the visitor is unlocked and can win again — enforcing
    one active reward per order without a schema migration.
- `src/components/shop/MemoryDiscountGame.js`: locked visitors see their
  existing gift/code with the hint «استخدم هذا الخصم في طلبك أولاً» and no
  playable deck; Again is disabled.
- Regression coverage: `test-game-api` 69/0 (one-active-reward lock, replay,
  unlock-after-use), `test-game-coupons` 259/0, `memory-game` 31/0,
  `game-lock` browser 9/0, `game-play` 7/0, `drawer-viewports` 20/0,
  `gift-viewports` 3/0. `npm test` → 16 SQL suites actually ran, 0 skipped;
  `npm run build` + `build-production` + `gate:production` + `wrangler
  deploy --dry-run` clean.

Released 2026-12-26: commit `6e9b411` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `7ab9a4b2-da02-4e07-b462-7fdf0ce21ab3` (100%). Live
`index-DAIeBIQH.js` and `ProductPage-D7KirZYB.js` are sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved; `/api/game` OPTIONS 204; live browser lock check 6/0
(first win shows gift/code, reopening the drawer shows the same unused reward
with no playable deck and Again disabled). Rollback target for this version is
`57d9b272-4a64-45f8-b6ec-519458188643`:
`npx wrangler rollback 57d9b272-4a64-45f8-b6ec-519458188643 --config wrangler.production.toml`.

### 13.42 In-app browser dialog centering + game timeout UX (2026-12-27, owner-approved)

Owner request: in Instagram in-app browser the game/Find-my-size dialogs sat
too low and looked inconsistent vs Safari/Chrome; when the game timer ends show
`Time out` with a clear `Try again` action. Owner also asked to commit, push
and deploy.

- `scripts/lib/css-original.css` (source of truth, then `npm run css:split`):
  - `.size-finder-overlay`: safe-area-aware padding on all sides (top/right/
    bottom/left) so in-app browser toolbars/status bars don't crowd the sheet.
  - `.size-finder-dialog`: `width: min(100%, 860px)`, centered with `margin:auto`,
    `max-height` uses `100dvh`/`100svh` minus safe-area insets (prevents the
    sheet from being pushed low by dynamic browser chrome).
  - Mobile (`<=640px`): replaced bottom-sheet (`align-items:flex-end`, 92dvh,
    top-only radius) with a centered inset sheet (`align-items:center`,
    full radius, safe-area max-height). Keeps the same luxury look but stable in
    Instagram/Facebook in-app browsers and Safari/Chrome.
  - Bottom padding reduced to safe-area + 24px (scroll-to-top is no longer
    present; no fake reserved gap).
- `src/components/shop/MemoryDiscountGame.js`: lost state now shows a clear
  `Time out` label and a `Try again` button (keeps `playAgain` flow/countdown).
- Tests updated: `test-memory-game` (Time out/Try again), `test-fit` (centered
  inset sheet / svh / safe-area padding contract).
- Gates: `npm test` → 16 SQL suites actually ran, 0 skipped; build + deployable
  `build-production` + `gate:production` + `wrangler --dry-run` clean.

Released 2026-12-27: commit `fe9e024` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `115dc14b-7b54-4c5c-9dfa-5f6256015765` (100%). Live
`index-BA8uyRHt.js` and `ProductPage-CTxo_Na6.js` are sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved. Rollback target for this version is
`7ab9a4b2-da02-4e07-b462-7fdf0ce21ab3`:
`npx wrangler rollback 7ab9a4b2-da02-4e07-b462-7fdf0ce21ab3 --config wrangler.production.toml`.

### 13.43 Game timeout "Wasted" curtain (2026-12-27, owner-approved)

Owner request: only one Again button on timeout; when time ends show a creative
end state like a curtain dropping: "Wasted" then "Time out" then "Play again".

- `src/components/shop/MemoryDiscountGame.js`: on `status === 'lost'` the top
  HUD Again button is hidden; a motion overlay drops a dark curtain over the
  board and reveals `WASTED` → `TIME OUT` → a single `Play again` button (reuses
  existing `playAgain()` countdown flow). `prefers-reduced-motion` respected.
- `scripts/test-memory-game.mjs`: updated contract for the single timeout action.
- Local browser check (`game-lost`): 4/0 passed (one visible Play again, WASTED,
  TIME OUT, top Again hidden).

Released 2026-12-27: commit `6cbd5a7` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `cf5d9485-2154-4dec-8902-c6b96e135d2e` (100%). Live
`index-Du9tv0lw.js` and `ProductPage-DTsmucwK.js` sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved. Rollback:
`npx wrangler rollback 115dc14b-7b54-4c5c-9dfa-5f6256015765 --config wrangler.production.toml`.

### 13.44 Game timeout centering + single Start/Play-again actions (2026-12-27, owner-approved)

Owner request: center WASTED exactly and balance TIME OUT under it; show no
"Again" while playing or after winning — only Start before play and Play again
on loss.

- `src/components/shop/MemoryDiscountGame.js`: top control renders only on
  `idle` as `Start` (no Again during play/win). Loss overlay text container is
  full-width and uses letter-spacing compensation (`padding-left` matching
  letter-spacing) so WASTED/TIME OUT stay visually centered and balanced.
- `scripts/test-memory-game.mjs`: contract updated for Start-only top control.
- Gates: `npm test` → 16 SQL suites actually ran, 0 skipped, 0 failed;
  `memory-game 32/0`; local lost-state browser check 4/0; build + deployable
  `build-production` + gate + wrangler dry-run clean.

Released 2026-12-27: commit `a914e34` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `63cb6c40-7886-41db-b246-518c13633dec` (100%). Live
`index-CO1G8NRB.js` and `ProductPage-BbWMqmCw.js` sha256-identical to
`build-production`; live smoke 116/0; `X-Robots-Tag: noindex, nofollow,
noarchive` preserved. Rollback:
`npx wrangler rollback cf5d9485-2154-4dec-8902-c6b96e135d2e --config wrangler.production.toml`.

### 13.45 Shared 100-use game coupon pool + reward availability fix (2026-12-28, owner-approved)

Owner report: ~50 codes existed in Admin → Game Discounts, yet winners saw
"You won. Your reward will be announced soon." Root cause: `poolHasReward()`
filtered `ZASHM_GAME:%` and took `.limit(5)` before checking for `available`
state; the first 5 rows were already `assigned`, so `rewardAvailable` was
`false` despite 33 ready codes. Owner decision: codes are shared (each usable
by up to 100 customers), batches can reach 100 codes, and existing unused codes
are upgraded to the shared model.

- `api/_game.js`: ready-only prefix filter + `order('usageCount', { ascending: true })` +
  `.limit(200)` for `poolHasReward` and `pickFromPool`; `pickFromPool` chooses
  randomly among the least-used redeemable codes and performs no row rewrite.
  Visitor-bound legacy `assigned` lookup filters by `:visitorHash` suffix.
  Active-reward lock now also uses a signed HttpOnly `zashm_game_code` cookie
  bound to `zashm_game_vid` (checked against the coupon row's active/date/usage
  window); per-visitor (3/24h) and per-IP (12/15m) caps remain.
- `api/_game-pool.js`: `GAME_CODE_USE_LIMIT = 100`; `poolStats` classifies a
  shared code as `redeemed` only when `usageCount >= usageLimit`.
- `api/admin/_game-coupons.js`: `MAX_PER_BATCH = 100`, `MAX_AVAILABLE_POOL = 200`,
  generated `usageLimit = GAME_CODE_USE_LIMIT`; safe-delete guard unchanged.
- `src/pages/AdminApp.js`: 100-code batches, shared-code copy, `uses` counter,
  and `Used up` status for exhausted codes.
- `scripts/test-game-api.mjs` (86/0) and `scripts/test-game-coupons.mjs`
  (267/0): regression coverage for assigned-first pool layout, shared claims,
  least-used distribution, signed reward cookie lock, 100-code batches and
  200-code pool cap.
- Production data update (read + PATCH only on unused `ZASHM_GAME:%` rows):
  48 unused codes updated to `usageLimit = 100`, including 15 legacy assigned
  rows converted back to `ZASHM_GAME:available:<batch>`; 1 already-used row
  left untouched. No orders or other coupons modified.

Gates: `npm test` → 16 SQL suites actually ran on temporary PostgreSQL 17
cluster, 0 skipped, 0 failed; `npm run build` and deployable `build-production`
passed with no CI marker/placeholder; `npm run gate:production` → 0 problems;
`wrangler deploy --dry-run` clean.

Released 2026-12-28: commit `36a8547` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `797e06ff-95e8-4dbf-8c24-5c93bdce53af`. Live `/api/game start`
→ `rewardAvailable: true`; live start → reward → locked start end-to-end passed
(10% code, signed reward cookie, same code returned while active); live
`index-DrZTotPY.js`, `AdminApp-Dujiuv24.js` and `ProductPage-Dip6HUcR.js`
sha256-identical to `build-production`; live smoke 116/0; `X-Robots-Tag:
noindex, nofollow, noarchive` preserved. Rollback (code only; the 48 upgraded
coupon rows remain shared unless separately reverted):
`npx wrangler rollback 63cb6c40-7886-41db-b246-518c13633dec --config wrangler.production.toml`.

### 13.46 Effectively unlimited shared game codes (2026-12-29, owner-approved)

Owner asked whether one game code should be usable by an unlimited number of
ordinary shoppers and how to distribute any pool size (50/100/150…). Decision:
keep `api/orders.js` + `supabase/atomic_place_order.sql` untouched. SQL checkout
treats `usageLimit = 0` as "no uses remaining" and `api/_lib.js` caps the admin
validator at `1,000,000`, so effectively unlimited is `usageLimit = 1000000`
rather than a NULL/0 semantics change across order lifecycle functions.
Winners still get the least-used redeemable code, so any pool size spreads
evenly, and the owner can rotate/pause codes via Add/Replace at any time.
Trade-off: broader sharing lowers per-code abuse visibility and increases total
discount liability; Add/Replace rotation and date windows remain the controls.

- `api/_game-pool.js`: `GAME_CODE_USE_LIMIT = 1000000`.
- `api/admin/_game-coupons.js`: `MAX_PER_BATCH = 500`, `MAX_AVAILABLE_POOL =
  1000`, `MAX_LIST = 1000`, validation/error copy updated.
- `api/_game.js`: ready pool query `.limit(1000)`.
- `src/pages/AdminApp.js`: batch input max 500, effectively-unlimited copy,
  `N uses · unlimited` display for `usageLimit >= 1000000`.
- `scripts/test-game-api.mjs` (86/0) and `scripts/test-game-coupons.mjs`
  (271/0): updated and expanded for 1,000,000-use codes, 500-code batches,
  1000-code pool cap, and exhausted-code classification.

Gates on prepared code: `npm test` → 16 SQL suites actually ran on temporary
PostgreSQL 17 cluster, 0 skipped, 0 failed; `npm run build` and deployable
`build-production` passed with no CI marker/placeholder; `npm run gate:production`
→ 0 problems; `wrangler deploy --dry-run` clean.

Production data update (read + PATCH only on the 48 unused `ZASHM_GAME:%`
rows): `usageLimit` 100 → 1000000; the 1 already-used historical row was left
untouched. No orders or other coupons modified.

Released 2026-12-29: Worker version
`c15153a7-e61b-4e3d-a878-e314592dbe85`. Live smoke 116/0, `X-Robots-Tag:
noindex, nofollow, noarchive` preserved; live `index-DaUO-Yrc.js`,
`AdminApp-BkArcBZR.js`, `ProductPage-BmNeKQt9.js` and `index-D_fEggDj.css`
sha256-identical to `build-production`; live `/api/game` start → reward (10%
`PLAY…`) → locked start passed. Rollback:
`npx wrangler rollback 797e06ff-95e8-4dbf-8c24-5c93bdce53af --config wrangler.production.toml`
(code only; the 48 upgraded coupon rows stay effectively unlimited unless
separately reverted).

### 13.47 Game discount pause + product/category targeting + marketing controls (2026-12-31, owner-approved)

Owner request: pause the game discount at any time, limit it to selected
products/categories, and add useful marketing controls. No schema migration was
needed: settings live in one internal `coupons` row `ZASHMGAMECONFIG` whose
description is `ZASHM_GAME:config:v1\n{...}`; the row is always `active=false`
so it can never be redeemed, hidden from the admin discounts list, and defaults
to live/all when absent.

- `api/_game-pool.js`: shared config parse/serialize + `gameCouponAppliesToProduct` (`all` / `products` / `categories`).
- `api/admin/_game-coupons.js`: `POST/PATCH { action:'config' }` (requires `discounts.write`, rate-limited) saves pause/resume and targeting; batch generation accepts optional `minOrderAmount` + `maxDiscount`; GET returns `config`; pool/config reads are separated so a full pool can never hide the settings row.
- `api/_game.js`: `status` action; `start` returns `enabled/applicable` and issues no token for paused or non-targeted products; `reward` refuses claims while paused.
- `api/coupons/validate.js`: game codes enforce pause + product/category scope against `products_public` (never trusts a client category when lookup misses); config/catalogue errors fail closed.
- `api/orders.js`: checkout independently re-checks pause + scope on game codes before pricing; normal codes are unaffected.
- `src/components/shop/MemoryDiscountGame.js` + `ProductPage.js`: storefront checks status with `productId/category` and hides the game when paused or not applicable.
- `src/pages/AdminApp.js` + `src/store.js`: pause-now / resume, scope selector, product search/checkbox list, category chips, optional min order + max discount, per-code unlimited display, and a marketing playbook.
- `scripts/test-game-config.mjs` (new) + `scripts/test-game-api.mjs` (103/0), `scripts/test-game-coupons.mjs` (300/0), `scripts/test-order-pricing.mjs` (136/0), `scripts/test-memory-game.mjs` (32/0).

Gates: `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 16 SQL suites actually ran on
temporary PostgreSQL 17 cluster, 0 skipped, 0 failed; `npm run build` passed;
`gate:production` 0 problems; `wrangler deploy --dry-run` clean.

Released 2026-12-31: commit `6b9532b` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `0a582da5-fc92-4c26-a5cc-25da1e98c018`. Live smoke 116/0;
`X-Robots-Tag: noindex, nofollow, noarchive` preserved; live
`/api/game status` → `{"enabled":true,"applicable":true,"rewardAvailable":true}`;
live `index-U8U--MiY.js`, `AdminApp-CaoSOHP6.js` and `ProductPage-D0gNHzD6.js`
sha256-identical to `build-production`. Rollback:
`npx wrangler rollback 9f241fa3-7a8b-42f6-99a6-4d8f4d17e742 --config wrangler.production.toml`
(config row is created only when the owner saves settings; no data migration).

### 13.48 Floating single-use memory game with batch rotation + low-stock warning (2026-12-31, owner-approved)

Owner request: turn Match & Unlock into a small floating icon box opposite
WhatsApp (not embedded in product pages), award a random single-use discount
code from a dashboard-configured batch (e.g. 100 codes), warn the dashboard
when the batch approaches depletion (e.g. 90 used / 10 left), and distribute
newly generated batches first.

- `src/components/shop/MemoryDiscountGame.js` + `src/App.js` + `src/pages/ProductPage.js`: game is now a portalled `.game-fab` on storefront routes (hidden in checkout, admin, cart drawer, size finder, and while its own drawer is open), opposite the WhatsApp FAB on the right; removed from the product page section. Global `/api/game` calls no longer send product context.
- `api/_game-pool.js`: `GAME_CODE_USE_LIMIT = 1`; `poolStats()` counts any used row as redeemed, exposes `available/assigned/redeemed/inactive`, `latestReady`, `lowStock` at `10%` or fewer remaining in the latest batch (`LOW_STOCK_RATIO = 0.1`), and `outOfStock`.
- `api/_game.js`: `pickFromPool(visitorId)` atomically compare-and-swaps a random unused row from the newest batch (`available:<batch>` → `assigned:<batch>:<visitorHash>`, `usageLimit = 1`); older batches are used only after the newest is exhausted. Global `status/start` always applies to the floating game and returns the configured redemption scope.
- `api/admin/_game-coupons.js`: new batches default to `mode: 'replace'` so distribution starts from the new batch and old available rows (including legacy shared/used rows) are paused; explicit `mode: 'add'` keeps older ready codes as backup. Still capped at 500/gen and 1000 available.
- `src/pages/AdminApp.js` + `src/store.js`: panel defaults to Replace, explains single-use/newest-batch semantics, shows a `role="alert"` low-stock/out-of-stock warning with the latest-batch remaining count and a prompt to generate new codes, and marks any used game row as used up even if a legacy row stored a huge limit.
- `api/_lib.js` + `api/orders.js`: legacy shared game rows are treated as single-use even with an old `usageLimit = 1000000`; checkout normalizes such a row to `usageLimit = 1` under a `usageCount = 0` guard before the atomic order RPC, so concurrent orders cannot double-redeem it. Normal coupons are unaffected.
- `scripts/lib/css-original.css` (+ generated `src/index.css`, `scripts/lib/css-order.json`): `.game-fab` matches WhatsApp sizing/offsets on the opposite side (`right`, desktop 44px / mobile 54px), `z-index: var(--floating-action-z)` (30000), safe-area offsets; both FABs hide while `body.size-finder-open` or `body.game-drawer-open`.
- Tests: `test-game-api` 118/0, `test-game-coupons` 333/0, `test-memory-game` 36/0, `test-game-config` 27/0, `test-order-pricing` 141/0; full `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed (temporary PostgreSQL 17 cluster ran, 0 skipped). `npm run build`, production `build-production`, `gate:production` (0 problems) and `wrangler deploy --dry-run` clean.

Released 2026-12-31: commit `33bada7` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `7ae947d0-f909-4f35-b323-e58e2a628fad`. Live smoke 116/0, 0
skipped; `X-Robots-Tag: noindex, nofollow, noarchive` and CSP preserved; live
`/api/game status` → `{"enabled":true,"applicable":true,"scope":"products","rewardAvailable":true}`,
OPTIONS 204; live `index-BbQumg52.js`, `index-CKFXFaTo.css`,
`AdminApp-Dmi_5O6B.js`, `AdminApp-SK1cpEQw.css`, `ProductPage-fFFp_2Cy.js`,
`ProductPage-Ci69MWJF.css` are sha256-identical to `build-production`.
Real-browser live check passed at 320/375/768/1440px (game FAB right, WhatsApp
left, visible/gold, z-index 30000, no horizontal overflow; game drawer hides
both FABs and restores on close; game FAB present on `/shop` and hidden on
`/checkout`). No production coupon rows or orders were modified by this release;
owner can generate a fresh 100-code batch in Admin → Game Discounts (default
Replace) to rotate the existing pool. Rollback:
`npx wrangler rollback 0a582da5-fc92-4c26-a5cc-25da1e98c018 --config wrangler.production.toml`
(code only; existing coupon rows keep their stored limits, and this new code
already treats any used game row as spent).

### 13.49 Simplified game discounts dashboard + fixed EGP rewards + old-code cleanup (2026-12-31, owner-approved)

Owner request: keep only code generation (percentage or fixed EGP discount, max
discount, min order price), a whole-game pause/run button, and the existing game
codes list; remove the rest of the panel; delete all old game codes so fresh
batches can be generated.

- `src/pages/AdminApp.js` + `src/store.js`: rebuilt `GameDiscountsPanel` with
  discount type (Percentage % / Fixed amount EGP), value, count (1–500),
  optional min order and max discount, single Game live/paused toggle, low/out
  of-stock alert, stats, filters, and codes table; removed targeting UI,
  marketing playbook, batch mode selector and date pickers. Added “Delete all
  old codes” confirmation wired to `POST /api/admin/game-coupons { action:'clear' }`
  via `clearGameCoupons`.
- `api/admin/_game-coupons.js`: `validateBatchInput` accepts `type:
  'percentage' | 'fixed'` with `value` (legacy `percentage` alias retained),
  fixed EGP capped at 10,000,000 with 2 decimals, generates `type/value/
  discountValue`; config validation reduced to `{ enabled }`; new `clear`
  action deletes unreferenced game pool rows, keeps rows tied to non-cancelled
  orders and pauses them (coupon invariant preserved), requires
  `discounts.write` and is rate-limited.
- `api/_game-pool.js`: config is now `{ enabled }` only; legacy stored
  `scope/productIds/categories` keys are ignored and dropped on save.
- `api/_game.js`: reward/start responses carry `{ code, type, value,
  percentage? }`; `status/start` always report `applicable:true, scope:'all'`;
  pause still blocks start/reward.
- `api/coupons/validate.js` + `api/orders.js`: game codes enforce whole-game
  pause only; legacy product/category targeting is ignored, so a running game
  works on any product; normal coupons unaffected.
- `src/components/shop/MemoryDiscountGame.js`: gift reveals display `X% OFF`
  or `X EGP OFF` and “Single use at checkout · valid on any product”.
- Tests updated: `test-game-coupons` 357/0, `test-game-api` 127/0,
  `test-game-config` 22/0, `test-memory-game` 37/0, `test-order-pricing` 140/0,
  `test-coupons` 97/0, `test-final-hardening` 339/0; full
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed with temporary PostgreSQL 17
  cluster ran, 0 skipped, 0 failed. `npm run build`, production
  `build-production` + prerender, `gate:production` (0 problems) and
  `wrangler deploy --dry-run` clean.

Production data cleanup (backup first at ignored
`backups/game-cleanup-1798737510584.json`): 49 pool rows existed (48 unused
legacy `available` rows + 1 used `assigned` row `PLAY6Y8M5LWW` referenced by
pending order `ZSH-MY3L0WCW-1398EC57`). Deleted the 48 unreferenced old rows;
kept `PLAY6Y8M5LWW` and paused it (`active=false`) because the coupon invariant
forbids deleting a code referenced by a non-cancelled order. Config row
`ZASHMGAMECONFIG` description rewritten to `ZASHM_GAME:config:v1
{"enabled":false}` (game remains paused; owner can press “Run game” after
generating fresh codes). No other coupons or orders touched.

Released 2026-12-31: commit `be9e12e` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `dc398189-c738-4366-b4cf-435c971a54e7`. Live smoke 116/0/0
(one earlier run had a transient 877ms median TTFB vs 800ms limit; rerun
passed); `X-Robots-Tag: noindex, nofollow, noarchive` preserved; live
`/api/game status` → `{"enabled":false,"applicable":true,"scope":"all","rewardAvailable":false}`;
live `index-ClLkP7-L.js`, `index-CKFXFaTo.css`, `AdminApp-_nEu2EIf.js`,
`AdminApp-SK1cpEQw.css`, `ProductPage-4_at5vAL.js`, `ProductPage-Ci69MWJF.css`
sha256-identical to `build-production`. Rollback:
`npx wrangler rollback 7ae947d0-f909-4f35-b323-e58e2a628fad --config wrangler.production.toml`
(code only; deleted legacy coupon rows are not restored by a code rollback and
can be re-imported from the backup file if needed).

### 13.50 Game reward hold window + recycling unused codes + stale-visitor recovery (2026-12-31, owner-approved)

Owner request: a won discount must keep showing to the winner until they use it
in an order; if they do not use it, it is redistributed to someone else; if they
return later and their code was used by someone else, they must be allowed to
play again; verify before pushing that everything works, is secure, and no one
can manipulate codes for a larger discount.

- `api/_game-pool.js`: assigned tags now record the hold start server-side as
  `ZASHM_GAME:assigned:<batch>:<assignedAtMs>:<visitorHash>`; added
  `GAME_REWARD_HOLD_MS = 24h`, `assignedHoldExpired()`, and
  `releaseExpiredRewards(sb)` which compare-and-swap updates expired unused
  active assigned rows back to `available:<batch>` (id + description +
  active + usageCount=0 guard) so it cannot race a claim or checkout. Legacy
  untimestamped assigned tags are parsed and recycled rather than locking a
  code forever.
- `api/_game.js`: claims stamp `Date.now()` into the assigned tag; pool reads
  release expired holds lazily; `start` / `reward` / `status` no longer treat
  an expired hold as active; cookie reward lookup now also requires the row to
  still be assigned to that visitor within the hold window, so a recycled code
  claimed/used by someone else never keeps the old visitor locked and never
  exposes the new holder's reward. Tamper resistance is unchanged: codes,
  visitor/play/reward tokens and hold timestamps are server-side or HMAC-signed;
  checkout still recomputes discounts in `atomic_place_order()` with one use.
- `api/admin/_game-coupons.js`: dashboard load recycles expired holds before
  computing stats so ready/assigned counts stay accurate.
- `src/components/shop/MemoryDiscountGame.js`: removed a stale `setGameScope`
  call left from the targeting removal (it threw inside the status effect and
  reset the paused flag), and updated the reward comment.
- `src/pages/AdminApp.js`: panel copy explains the 24-hour hold and return to
  pool.
- Tests: `test-game-api` 154/0 including recycled-code, stale-cookie and
  another-player-used scenarios; `test-game-coupons` 371/0 including tag
  parsing and CAS release; `test-memory-game` 39/0; `test-game-config` 22/0;
  `test-order-pricing` 140/0. Full `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed
  with temporary PostgreSQL 17 cluster ran, 0 skipped, 0 failed. `npm run build`,
  production `build-production` + prerender, `gate:production` (0 problems)
  and `wrangler deploy --dry-run` clean.

Production note: during implementation the owner generated a fresh 100-code
batch (batch `77a84274fc54`, active) and set the game to live; this release did
not modify those rows (verified 100 active ready codes + config
`{"enabled":true}`, old paused used `PLAY6Y8M5LWW` unchanged).

Released 2026-12-31: commit `d45913b` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `678ce481-1756-4fe1-8468-45975c1901c7`. Live `/api/game status`
→ `{"enabled":true,"applicable":true,"scope":"all","rewardAvailable":true}`;
`X-Robots-Tag: noindex, nofollow, noarchive` preserved; live
`index-D3IgR56m.js`, `index-CKFXFaTo.css`, `AdminApp-BbzBXK49.js`,
`AdminApp-SK1cpEQw.css`, `ProductPage-D9wyEfrq.js`, `ProductPage-Ci69MWJF.css`
sha256-identical to `build-production`; `setGameScope` absent from the live
bundle. Smoke 115/1 with only the external edge-latency check failing transiently
(median TTFB 991–1258ms vs 800ms while Supabase/Workers connectivity was
degraded; earlier release passed 116/0 and all security/header/metadata checks
passed here). Rollback:
`npx wrangler rollback dc398189-c738-4366-b4cf-435c971a54e7 --config wrangler.production.toml`
(code only; existing coupon rows untouched).

### 13.51 Fix held reward hidden by empty-pool message on reopen (2026-12-31)

Bug report: after winning an offer, closing and reopening the game showed
“No rewards available right now. Please check back soon.” instead of the
player's held code.

Cause: `/api/game start` correctly returned `rewardLocked:true` +
`activeReward` for a visitor with an unused held reward, but the drawer checked
`rewardAvailable === false` before checking the lock and exited into the
no-rewards message. The backend also reported `rewardAvailable:false` on a
locked start, which was misleading and broke cached older clients.

- `src/components/shop/MemoryDiscountGame.js`: checks `enabled/applicable`,
  then renders the locked active reward before evaluating the no-ready-pool
  message.
- `api/_game.js`: locked `start` responses now report `rewardAvailable:true`
  (with `rewardLocked:true`, `token:''`, `activeReward`) so already-loaded old
  bundles also show the held code.
- Tests: `test-game-api` 158/0 (includes empty ready pool + held reward),
  `test-memory-game` 40/0 (asserts lock branch precedes no-rewards return);
  full `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed (PostgreSQL 17 cluster ran,
  0 skipped/0 failed); build, production artifact, gate, dry-run clean.

Released 2026-12-31: commit `01e4787` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `8e9984b2-ee9b-4f9c-9151-1a476e8d8893`. Live `/api/game status`
→ `{"enabled":true,"applicable":true,"scope":"all","rewardAvailable":true}`;
live smoke 116/0/0; live `index-Bj9V3VDz.js`, `AdminApp-CVVAXqEg.js`,
`ProductPage-C_7ynZPA.js`, CSS assets sha256-identical to `build-production`.
Rollback: `npx wrangler rollback 678ce481-1756-4fe1-8468-45975c1901c7 --config wrangler.production.toml`.

### 13.52 Game FAB on home only + translucent floating actions (2026-12-31)

Owner request: keep the game button on the home page only like WhatsApp, and
make both floating action buttons slightly transparent.

- `src/App.js`: `MemoryDiscountGame` now mounts only when
  `currentPage === 'home' && !cartOpen` (same gate as `WhatsAppButton`).
- `scripts/lib/css-original.css` (regenerated `src/index.css` via
  `npm run css:split`): both `.whatsapp-fab` and `.game-fab` sit at
  `opacity: 0.8` at rest and transition to `opacity: 1` on hover/focus-visible,
  keeping labels/controls accessible while letting underlying content show
  through slightly.
- Tests: updated mount assertions in `test-memory-game` and `test-game-api`;
  added translucency/hover-opacity assertions in `test-memory-game` and
  `test-final-hardening`. `test-memory-game` 42/0, `test-game-api` 158/0,
  `test-final-hardening` 341/0; full `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed
  with temporary PostgreSQL 17 cluster (0 skipped, 0 failed). `npm run build`,
  `build-production` + prerender, `gate:production` (0 problems) and
  `wrangler deploy --dry-run` clean.

Released 2026-12-31: commit `1b5a5b9` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `4c3cf079-ba97-4b84-ab89-f90eef7fa06c`. Live assets
`index-BgSC4mD5.js`, `index-4aix_gBL.css`, `AdminApp-C_iicV41.js`,
`AdminApp-SK1cpEQw.css`, `ProductPage-BZxjWPLS.js`, `ProductPage-Ci69MWJF.css`
sha256-identical to `build-production`; live `/api/game status` →
`{"enabled":true,"applicable":true,"scope":"all","rewardAvailable":true}`;
live smoke 116/0/0. Rollback:
`npx wrangler rollback 8e9984b2-ee9b-4f9c-9151-1a476e8d8893 --config wrangler.production.toml`
(code/CSS only; coupon rows untouched).

### 13.53 Show held game reward immediately on reopen (2026-12-31)

Bug report: after winning an offer, closing and reopening the game showed the
held offer, but only after a short network delay (idle board + "Preparing…"
first).

Cause: `openDrawer()` reset the board and cleared the displayed reward, then
waited for `/api/game start` before painting the locked reward. Opening the
drawer also happened before any prefetch on page load.

- `src/components/shop/MemoryDiscountGame.js`: remembers the last server-issued
  held reward in memory (`heldRewardRef`, never persisted) when claimed, when
  `start` returns `rewardLocked`/`activeReward`, or when the mount `status`
  request prefetches it. On reopen, a cached held reward is painted immediately
  (`showHeldReward`) before `beginSession({ prefetch })` revalidates with the
  server silently (`setStarting(!hadPrefill)`); the server remains
  authoritative and any used/expired/reassigned reward clears the cache and
  falls back to a fresh game state. A failed revalidation keeps the cached
  offer visible; checkout still validates the code server-side.
- `api/_game.js`: `status` now prefetches `rewardLocked`/`activeReward` for an
  existing signed visitor (never creates a visitor, returns neither when
  paused, and only exposes the requester's own reward). This makes the offer
  appear instantly even after a page reload/navigation and avoids a pool query
  when the visitor already has a held reward.
- Tests: `test-game-api` 166/0 (status prefetch for the owner, no reward for
  another visitor/anonymous, pause hides it); `test-memory-game` 47/0 (cache is
  memory-only, paint precedes background refresh, no loading flash). Full
  `ZSHM_REQUIRE_SQL_TESTS=1 npm test` passed with temporary PostgreSQL 17
  cluster (0 skipped, 0 failed); `npm run build`, `build-production` +
  prerender, `gate:production` (0 problems) and `wrangler deploy --dry-run`
  clean.

Released 2026-12-31: commit `b7d1010` on `origin/fix/mobile-ux-a11y-audit`;
Worker version `9bf2d977-c18d-4f3e-8fe4-0d6502209cc0`. Live assets
`index-Br0Kkc0d.js`, `index-4aix_gBL.css`, `AdminApp-C1kUs1Gr.js`,
`AdminApp-SK1cpEQw.css`, `ProductPage-B7qwk9pW.js`, `ProductPage-Ci69MWJF.css`
sha256-identical to `build-production`; live `/api/game status` →
`{"enabled":true,"applicable":true,"scope":"all","rewardAvailable":true,"rewardLocked":false}`;
live smoke 116/0/0. Rollback:
`npx wrangler rollback 4c3cf079-ba97-4b84-ab89-f90eef7fa06c --config wrangler.production.toml`
(code only; coupon rows untouched).

### 13.54 Remove the catalogue snapshot and stale product shells (2027-01-02, deployed §13.55)

Deleted-product URLs could still answer a stale `200` with old metadata/JSON-LD
because two snapshot artefacts and two build caches outlived the live product:
`config/catalogue-snapshot.json` (offline prerender fixture) and
`public/catalog-snapshot.json` (storefront fallback) still listed
`ZIP JACKET 1796085669542921` and `Luxury Suit 1796578839908853` after both
were removed from `products_public`, and the Worker trusted
`/prerendered-products.json` as proof of existence without a live lookup.

- **Removed:** `config/catalogue-snapshot.json`,
  `public/catalog-snapshot.json`, `scripts/catalogue-snapshot.mjs`,
  `scripts/resilience-exclude.json`, the `catalogue:snapshot` npm script, the
  `ZASHM_CATALOGUE_SNAPSHOT` / `ZASHM_SKIP_CATALOGUE_FETCH` build inputs, and
  the three unreferenced mirror images
  (`404b179c106528dbbdee5121.jpg`, `40744b4759a1ee77c58bd1ed.jpg`,
  `4d5079c674a642f3a494f56a.jpg`).
- **Storefront (`src/store.js`, `src/lib/resilience.js`):** only live
  `products_public` or the browser's own persisted cache exist; a failed live
  read records `productsSource: 'cache'` + `productsDegraded: true` and never
  loads a shipped catalogue snapshot. The `cache` source still keeps the server
  authoritative for missing-product blocking. `src/lib/security.js` bumps a
  local cache version and purges the old `zashm_db_products` key once on the
  next load so rows copied from the removed snapshot cannot linger in a
  visitor's browser (cart/wishlist are untouched).
- **Build/prerender (`scripts/prerender-products.mjs`):** reads only the live
  public view. `writeProductPages()` removes `build/product/<id>/` directories
  for ids no longer in the live catalogue (and the manifest lists only written
  live ids). `build:production:prep` and `build:production:ci` no longer
  prerender or switch off live reads; Vercel's build command is
  `node scripts/resilience-sync.mjs --best-effort && npm run build`.
- **Image mirror (`scripts/resilience-sync.mjs`):** now mirrors images only
  (no snapshot, exclusions, `--skip-catalog`, `--stamp` or `--skip-images`);
  `--dry-run`, `--prune`, `--force-prune`, `--best-effort` remain.
- **Worker (`src/lib/worker-runtime.mjs`):** every `/product/<id>` request
  checks live `products_public` before serving a prerendered shell, so a deleted
  product gets a real `404` and its old shell is never served; Supabase outages
  still fail open. The build manifest cache/fast path was removed.
- **Sitemap:** still advertises only available live rows that also have a
  built shell; a stale manifest id cannot keep a deleted product listed.
- **Tests:** `test-prerender`, `test-resilience`, `test-sitemap`,
  `test-stale-cart-isolation`, `test-cloudflare-worker`,
  `test-admin-fixes`, `test-ci-artifact-gate` updated (stale shell cleanup,
  legacy flags ignored, manifest id requiring live lookup, snapshot artefacts
  absent). Focused suites green; full results recorded in the final report.
- **Committed:** `ca06096` on `origin/fix/mobile-ux-a11y-audit`; deployed and
  the live test/junk row cleaned up with explicit owner approval in §13.55.

### 13.55 Deploy snapshot removal + clean test product + `papaparse` 5.7.2 (2027-01-02, owner-approved)

- **Production catalogue cleanup:** after a full backup
  (`backups/2027-01-01T23-56-51Z`, git-ignored and contains customer data),
  deleted the live junk/test product `1798733330859664` (`jjkjjkkkj`) through
  the admin deletion engine (`deleteProductRows`): 1 product row deleted,
  5 unreferenced product images removed, 0 cleanup failures, 0 shared files.
  `products_public` now contains only `1797345047503657` (Tailored Pant).
- **Dependency:** `papaparse` `^5.5.3` → `^5.7.2` (installed `5.7.2`);
  `npm audit --omit=dev` → 0 vulnerabilities. Its admin CSV import chunk stays
  lazy-loaded; the main storefront bundle has no PapaParse code.
- **Verification:** `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 57 suites /
  6,021 passed / 0 failed (temporary PostgreSQL 17 cluster ran; no SQL skip).
  `build-production` rebuilt with the production/workers.dev env and prerendered
  1 product page; `gate:production` `READY: 0 problem(s)`;
  `wrangler deploy --dry-run` clean. Live smoke against the deployed Worker:
  **116 passed / 0 failed / 0 skipped**. `/product/1797345047503657` → 200
  `Tailored Pant — ZASHM` with JSON-LD; deleted
  `1796085669542921`, cleaned `1798733330859664` and unknown `999999999` → 404;
  `/sitemap.xml` lists only the live Tailored Pant product. Browser matrix
  (320–1440): 572 passed / 0 failed / 57 warnings, no LCP/TTFB warnings.
  Read-only edge load probe: 2,100 requests / 139.6 rps, p50 96 ms,
  p95 176 ms, p99 244 ms, 0% errors. Full `verify:production` (with
  `ZASHM_TEMP_WORKERS_DEV=1`): `READY: 0 problem(s)`.
- **Deployed:** Worker version `971ff126-2306-48c7-ac06-3a9de13403b8`; live
  `index-BNcpEIR6.js`, `index-4aix_gBL.css`, `AdminApp-Cp-lv7r5.js`,
  `AdminApp-SK1cpEQw.css`, `ProductPage-BYBgq94J.js`, `ProductPage-Ci69MWJF.css`
  and `index.html` sha256-match `build-production`. Rollback:
  `npx wrangler rollback 9bf2d977-c18d-4f3e-8fe4-0d6502209cc0 --config wrangler.production.toml`.
  The temporary workers.dev origin remains globally `noindex` until domain
  cutover; backup-restore and live admin-write flows remain unverified from
  this environment.
- **Commit:** the `papaparse` bump (`package.json` / `package-lock.json`) and
  this documentation update were committed and pushed to
  `origin/fix/mobile-ux-a11y-audit` with explicit owner approval on 2027-01-02;
  initially deployed from the identical working tree before the commit.

### 13.56 Clear all dev-dependency advisories and redeploy (2027-01-02, owner-approved)

- **Dependencies (`devDependencies` only):** `vite` `7.3.7` → `7.3.8`
  (critical dev-server RCE advisory closed), `jsdom` `26.1.0` → `31.3.0`
  (high `parse5`/`ws` advisories closed; `ws` dropped from the tree,
  `parse5` `7.3.0` → `8.1.1`), and `npm audit fix` moved `semver` `6.3.1` →
  `6.3.2` and `terser` `5.48.0` → `5.51.4` (moderate advisories). No
  production dependency changed. `npm audit --audit-level=low` and
  `npm audit --omit=dev --audit-level=high` both report 0 vulnerabilities.
- **Test compatibility (`scripts/test-admin-navigation.mjs`):** jsdom 31
  serializes a zero inline length as `0px` instead of `0`; the layout
  assertion accepts `0` or `0px` via `/^0(?:px)?$/` without changing the
  expected layout.
- **Verification:** `ZSHM_REQUIRE_SQL_TESTS=1 npm test` → 57 suites /
  6,021 passed / 0 failed (temporary PostgreSQL 17 cluster ran; no SQL skip).
  `npm run build` → `READY TO DEPLOY`; production `build-production` rebuilt
  with the real Production env, noindex and prerender (1 product page), 41
  files; `verify:production` (with `ZASHM_TEMP_WORKERS_DEV=1`) `READY: 0
  problem(s)`; `gate:production` and `wrangler deploy --dry-run` clean.
- **Deployed:** Worker version `b221af99-1baa-465f-829b-a53a905a7858` at 100%
  (previous rollback target `971ff126-2306-48c7-ac06-3a9de13403b8`, rollback:
  `npx wrangler rollback 971ff126-2306-48c7-ac06-3a9de13403b8 --config wrangler.production.toml`).
  The built asset names are unchanged (`index-BNcpEIR6.js`,
  `index-4aix_gBL.css`, `AdminApp-Cp-lv7r5.js`, `AdminApp-SK1cpEQw.css`,
  `ProductPage-BYBgq94J.js`, `ProductPage-Ci69MWJF.css`), and live copies of
  those files plus `index.html` sha256-match `build-production`. Live smoke
  `116 passed / 0 failed / 0 skipped`; `/product/1797345047503657` → 200,
  deleted/cleaned/unknown products → 404; `/sitemap.xml` lists only the live
  product; `robots.txt` points at the workers.dev sitemap. No database,
  secret, or production data change was made. The temporary workers.dev
  origin remains globally `noindex` until custom-domain cutover.
- **Commit:** `package.json`, `package-lock.json`,
  `scripts/test-admin-navigation.mjs` and this record committed and pushed to
  `origin/fix/mobile-ux-a11y-audit` with explicit owner approval on
  2027-01-02, deployed from the identical working tree before the commit.
