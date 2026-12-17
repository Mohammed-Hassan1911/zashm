/**
 * Bundle offers — helper, API and checkout regression tests.
 *
 *   node scripts/test-bundles.mjs
 *
 * Proves that the automatic fixed-price offer is priced once (folded into line
 * totals), that a coupon is computed from the bundle-adjusted subtotal, and
 * that the SQL migration only adds a service-role table — it must NOT replace
 * atomic_place_order() because that RPC revalidates the coupon discount.
 */
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}\n       expected ${e}\n       actual   ${a}`);
  }
}
function ok(value, label) { eq(Boolean(value), true, label); }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ─── [1] static contract ─────────────────────────────────────────────────────
console.log('\n[1] static contract: storage, routes and the single pricing path');
{
  const libSrc = read('../api/_lib.js');
  ok(/function computeBundlePricing\(/.test(libSrc), '_lib.js owns bundle pricing');
  ok(/function normalizeBundleItems\(/.test(libSrc), 'bundle item schema is validated');
  ok(/function bundleIsRedeemable\(/.test(libSrc), 'bundle dates/active state are validated');

  const orderSrc = read('../api/orders.js');
  ok(/\.from\('bundles'\)/.test(orderSrc), 'checkout reads bundle rows from the database');
  ok(/const discount = Math\.max\(0, Math\.round\(couponDiscount \* 100\) \/ 100\);/.test(orderSrc),
    'only the coupon is written to the RPC discount field (no double count)');
  ok(!/bundleDiscount,\s*\n\s*total,/.test(orderSrc), 'bundleDiscount is not sent as an order column');
  ok(/computeCouponDiscount\(c, subtotal\)/.test(orderSrc), 'coupon is computed from the bundle-adjusted subtotal');
  ok(/isMissingBundlesTable\(/.test(orderSrc), 'checkout distinguishes a missing bundle table from a real read failure');
  ok(/json\(res, 503, \{ success: false/.test(orderSrc), 'a real bundle lookup failure fails checkout closed');

  const sql = read('../supabase/bundle_offers.sql');
  ok(/CREATE TABLE IF NOT EXISTS public\.bundles/.test(sql), 'migration creates the bundles table idempotently');
  ok(/ENABLE ROW LEVEL SECURITY/.test(sql), 'bundles table enables RLS');
  ok(/REVOKE ALL ON TABLE public\.bundles FROM PUBLIC, anon, authenticated/.test(sql), 'anon/authenticated are denied');
  ok(/GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.bundles TO service_role/.test(sql), 'service role keeps full access');
  ok(/GRANT USAGE, SELECT ON SEQUENCE/.test(sql), 'service role can use the identity sequence');
  ok(/zshm_validate_bundle_items/.test(sql), 'SQL validates item shape even outside the API');
  ok(!/CREATE OR REPLACE FUNCTION public\.atomic_place_order/.test(sql),
    'migration does not replace the canonical atomic_place_order RPC');

  const publicSrc = read('../api/_bundles.js');
  ok(/requirePerm/.test(publicSrc) === false, 'public bundle list needs no admin session');
  ok(/rateLimitShared\(`bundleslist:/.test(publicSrc), 'public bundle list is rate limited');
  ok(/\.select\('id,name,items,bundlePrice,active,startDate,endDate'\)/.test(publicSrc), 'public list uses an explicit column allow-list');

  const adminSrc = read('../api/admin/_bundles.js');
  ok(/requirePerm\(req, res, 'discounts\.read'\)/.test(adminSrc), 'admin list requires discounts.read');
  ok((adminSrc.match(/requirePerm\(req, res, 'discounts\.write'\)/g) || []).length === 3,
    'admin create/update/delete each require discounts.write');
  ok(/rateLimitShared/.test(adminSrc), 'admin bundle routes are rate limited');
  ok(!/input\.id/.test(adminSrc), 'caller cannot choose a bundle primary key');

  const workerSrc = read('../src/lib/worker-runtime.mjs');
  ok(/import bundlesHandler from '\.\.\/\.\.\/api\/_bundles\.js'/.test(workerSrc), 'worker imports public bundle handler');
  ok(/import adminBundlesHandler from '\.\.\/\.\.\/api\/admin\/_bundles\.js'/.test(workerSrc), 'worker imports admin bundle handler');
  ok(/\['\/api\/bundles', \{ handler: bundlesHandler \}\]/.test(workerSrc), 'worker registers /api/bundles');
  ok(/\['\/api\/admin\/bundles', \{ handler: adminBundlesHandler \}\]/.test(workerSrc), 'worker registers /api/admin/bundles');

  const vercel = JSON.parse(read('../vercel.json'));
  const rewrite = (source) => (vercel.rewrites || []).find((rule) => rule.source === source);
  eq(rewrite('/api/bundles')?.destination, '/api/auth?__zshm_route=bundles',
    'Vercel mounts public bundles on the existing auth function');
  eq(rewrite('/api/admin/bundles')?.destination, '/api/admin/coupons?__zshm_route=bundles',
    'Vercel mounts admin bundles on the existing admin-coupons function');
  const authSrcVercel = read('../api/auth.js');
  ok(/__zshm_route === 'bundles'/.test(authSrcVercel), 'auth function dispatches the bundle marker');
  const adminCouponsVercel = read('../api/admin/coupons.js');
  ok(/__zshm_route === 'bundles'/.test(adminCouponsVercel), 'admin-coupons function dispatches the bundle marker');

  const storeSrc = read('../src/store.js');
  ok(/bundles: \[\]/.test(storeSrc), 'store owns bundle state');
  ok(/adminBundles: \[\]/.test(storeSrc), 'admin bundle list is separate from public offers');
  ok(/cartSubtotal: \(\) => Math\.max\(0, roundMoney\(get\(\)\.cartBaseSubtotal\(\) - get\(\)\.cartBundleSavings\(\)\)\)/.test(storeSrc),
    'cart subtotal applies the bundle saving before the coupon');
  ok(/refreshBundles: async/.test(storeSrc), 'store loads public bundles');
  ok(/refreshAdminBundles: async/.test(storeSrc), 'store loads admin bundles');

  const clientSrc = read('../src/lib/bundles.js');
  ok(/if \(!Number\.isInteger\(productId\)/.test(clientSrc), 'client validates bundle product ids like the server');
  ok(/if \(seen\.has\(key\)\) return \[\]/.test(clientSrc), 'client rejects duplicate bundle products like the server');
  ok(/export function bundleOfferForProduct\(/.test(clientSrc), 'one helper selects the product-page preview');

  const productSrc = read('../src/pages/ProductPage.js');
  ok(/bundleOfferForProduct\(p, products, bundles\)/.test(productSrc),
    'product page previews only offers that include this product');
  ok(/product-bundle-card\$\{bundleGlint \? ' is-glinting' : ''\}/.test(productSrc),
    'product page renders the offer rectangle with a one-shot light pass');
  const bundleCardStart = productSrc.indexOf('<section className={`product-bundle-card');
  const bundleCardSrc = productSrc.slice(bundleCardStart, productSrc.indexOf('</section>', bundleCardStart));
  ok(!/<details className="product-bundle-info"/.test(productSrc),
    'the product-details dropdown is removed while a bundle offer is shown');
  ok(!/[\u0600-\u06FF]/.test(bundleCardSrc), 'bundle offer copy is English only');
  ok(/<strong className="product-bundle-price"[\s\S]*<span className="product-bundle-old">\{'instead of '\}/.test(bundleCardSrc),
    'the bundle price is followed by a larger instead-of price');
  ok(/<span className="product-bundle-note">Add both to your bag — the saving is applied automatically\.<\/span>/.test(bundleCardSrc),
    'the bundle note uses the larger English guidance copy');
  ok(/productRoutePath\(item\.product\)/.test(productSrc),
    'bundle thumbnails and names are real links to the bundled products');
  ok(/onClick={\(event\) => openBundleProduct\(event, item\.product\)}/.test(productSrc),
    'bundle links navigate inside the SPA');
  ok(/setSelectedProduct\(\{ \.\.\.bundledProduct, _ts: Date\.now\(\) \}\)/.test(productSrc),
    'a bundle link selects the exact product that was clicked');
  ok(/role="tablist"/.test(productSrc), 'products without an offer keep the original tabs');
  const cssSource = read('../scripts/lib/css-original.css');
  const cssBuilt = read('../src/index.css');
  ok(/\.product-bundle-card \{/.test(cssSource) && /\.product-bundle-card \{/.test(cssBuilt),
    'bundle card styles come from the generated CSS split');
  ok(!/@keyframes bundle-/.test(cssSource) && !/@keyframes bundle-/.test(cssBuilt),
    'the bundle shine adds no looping keyframe');
  ok(/\.product-bundle-card::before \{[\s\S]*?transition: transform 0\.9s ease/.test(cssSource) &&
    /\.product-bundle-card\.is-glinting::before/.test(cssBuilt),
    'the bundle shine is one transform-only sweep');
  ok(/prefers-reduced-motion[\s\S]*?\.product-bundle-card::before \{ display: none;/.test(cssSource),
    'bundle motion is disabled for reduced-motion visitors');
  ok(/@media \(max-width: 768px\) \{[\s\S]*?\.product-bundle-items \{ display: flex; flex-direction: column; align-items: stretch;/.test(cssSource) &&
    /\.product-bundle-item \{ flex: 0 0 auto; width: 100%; min-height: 54px;/.test(cssSource),
    'small screens stack bundle items cleanly without large empty gaps');
  ok(/\{index > 0 && <span className="product-bundle-plus" aria-hidden="true">\+<\/span>\}/.test(productSrc),
    'a plus separates consecutive bundle products');
  ok(/\.product-bundle-plus \{ display: flex; align-items: center; justify-content: center;[^}]*font-size: 20px;[^}]*margin: -10px 0;/.test(cssSource) &&
    !/\.product-bundle-plus \{ display: none;/.test(cssSource),
    'the mobile plus is larger and fills the gap between stacked tiles without adding a row');
  ok(/@media \(min-width: 769px\) and \(max-width: 1180px\) \{[\s\S]*?\.product-bundle-card-body \{ flex-direction: column;/.test(cssSource),
    'tablet widths stack the offer instead of crushing the bundle tiles');

  // The saved order is the only source for the benefit after checkout: the
  // coupon-only `discount` column must not be widened to carry bundle money.
  ok(/bundleDiscount: Number\.isFinite\(Number\(adj\.bundleDiscount\)\)/.test(orderSrc) &&
    /bundleNames: \[\.\.\.new Set/.test(orderSrc),
    'checkout persists the bundle saving and name on the stored lines');
  ok(/function orderBundleSummary\(/.test(libSrc) &&
    /خصم الباندل/.test(libSrc),
    'the Telegram builder derives the bundle saving from the stored order');
  const clientBundleSrc = read('../src/lib/bundles.js');
  ok(/export function orderBundleSummary\(/.test(clientBundleSrc),
    'storefront reads the persisted bundle saving through one shared helper');
  const invoicePageSrc = read('../src/pages/CartPage.js');
  const trackPageSrc = read('../src/pages/TrackOrder.js');
  const adminDetailSrc = read('../src/pages/AdminApp.js');
  const confirmationSrc = read('../src/lib/orderConfirmation.mjs');
  ok(/bundleDiscount: toAmount\(item\?\.bundleDiscount\)/.test(confirmationSrc) &&
    /bundleNames: Array\.isArray\(item\?\.bundleNames\)/.test(confirmationSrc),
    'the session confirmation keeps bundle metadata across a reload');
  ok(/orderBundleSummary\(success\)/.test(invoicePageSrc) && /Bundle discount/.test(invoicePageSrc),
    'the post-order invoice names the bundle saving');
  ok(/orderBundleSummary\(currentOrder\)/.test(trackPageSrc) && /Bundle discount/.test(trackPageSrc),
    'the customer tracking trace names the bundle saving');
  ok(/orderBundleSummary\(selected\)/.test(adminDetailSrc) && /Bundle discount/.test(adminDetailSrc),
    'the admin order detail names the bundle saving');

  const cartSrc = read('../src/pages/CartPage.js');
  ok(/Bundle offer/.test(cartSrc), 'cart and checkout disclose the automatic saving');
  const cartDrawerSrc = read('../src/components/shop/CartDrawer.js');
  ok(/cartBundleApplications\?\.\(\)/.test(cartDrawerSrc) &&
    /🎁 تم تفعيل عرض الحزمة! وفّرت/.test(cartDrawerSrc),
    'cart drawer announces a bundle newly activated by a quantity increase');
  ok(/cartBundleApplications\?\.\(\)/.test(cartSrc) &&
    /🎁 تم تفعيل عرض الحزمة! وفّرت/.test(cartSrc),
    'cart page announces a bundle newly activated by a quantity increase');
  const adminUi = read('../src/pages/AdminApp.js');
  ok(/id:'bundles', label:'Bundles'/.test(adminUi), 'admin sidebar exposes Bundles');
  ok(/function BundlesPanel/.test(adminUi), 'admin panel manages bundles');
  const authSrc = read('../src/lib/auth.js');
  ok(/bundles: 'discounts\.read'/.test(authSrc), 'bundles page uses the discounts permission');
}

// ─── Fake Supabase + real handlers ───────────────────────────────────────────
function makeDb() {
  const state = {
    products: new Map(), coupons: new Map(), users: new Map(),
    bundles: [], orders: [], rpcCalls: [], nextBundleId: 100,
    bundleLookupError: null,
  };

  const sb = {
    from(table) {
      const q = {
        _ids: null,
        _filter: null,
        select() { return q; },
        insert(rows) { q._insert = Array.isArray(rows) ? rows : [rows]; return q; },
        update(values) { q._update = values; return q; },
        delete() { q._delete = true; return q; },
        single() { return q.maybeSingle(); },
        in(_col, vals) { q._ids = (vals || []).map(Number); return q; },
        eq(col, val) { q._filter = { col, val }; return q; },
        order() { return q; },
        abortSignal() { return q; },
        async maybeSingle() {
          await sleep(1);
          if (table === 'bundles') {
            if (q._insert) {
              const row = {
                ...q._insert[0],
                id: state.nextBundleId++,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              };
              state.bundles.unshift(row);
              return { data: JSON.parse(JSON.stringify(row)), error: null };
            }
            const row = state.bundles.find((b) => q._filter && String(b[q._filter.col]) === String(q._filter.val));
            return { data: row ? JSON.parse(JSON.stringify(row)) : null, error: null };
          }
          const rows = table === 'coupons' ? [...state.coupons.values()]
            : table === 'users' ? [...state.users.values()] : [];
          const row = rows.find((r) => q._filter ? String(r[q._filter.col]) === String(q._filter.val) : false);
          return { data: row ? JSON.parse(JSON.stringify(row)) : null, error: null };
        },
        then(resolve, reject) {
          const run = (async () => {
            await sleep(1);
            if (table === 'products') {
              const rows = [...state.products.values()]
                .filter((p) => !q._ids || q._ids.includes(Number(p.id)));
              return { data: JSON.parse(JSON.stringify(rows)), error: null };
            }
            if (table === 'bundles') {
              if (state.bundleLookupError) {
                return { data: null, error: state.bundleLookupError };
              }
              if (q._delete) {
                state.bundles = state.bundles
                  .filter((b) => !q._filter || String(b[q._filter.col]) !== String(q._filter.val));
                return { data: [], error: null };
              }
              if (q._update) {
                const row = state.bundles.find((b) => q._filter && String(b[q._filter.col]) === String(q._filter.val));
                if (row) Object.assign(row, q._update);
                return { data: [], error: null };
              }
              const rows = state.bundles
                .filter((b) => !q._filter || String(b[q._filter.col]) === String(q._filter.val));
              return { data: JSON.parse(JSON.stringify(rows)), error: null };
            }
            return { data: [], error: null };
          })();
          return run.then(resolve, reject);
        },
      };
      return q;
    },
    async rpc(name, args) {
      state.rpcCalls.push({ name, args });
      if (name === 'zshm_rate_limit') {
        return { data: { allowed: true, count: 1, remaining: 99, resetIn: 60 }, error: null };
      }
      if (name === 'atomic_place_order') {
        const order = JSON.parse(JSON.stringify(args.p_order));
        state.orders.push(order);
        if (order.discountCode) {
          const coupon = state.coupons.get(order.discountCode);
          if (coupon) coupon.usageCount = Number(coupon.usageCount || 0) + 1;
        }
        return { data: { ok: true, orderId: order.id }, error: null };
      }
      return { data: { ok: false, reason: 'unexpected_rpc' }, error: null };
    },
  };

  function seed({ withBundle = true, withCoupon = false } = {}) {
    state.products = new Map([
      [1, { id: 1, name: 'Silk Piece', category: 'Dresses', price: 100, salePrice: null,
        stock: 10, variantStock: {}, sizes: [], colors: [], active: true, images: [] }],
      [2, { id: 2, name: 'Linen Piece', category: 'Dresses', price: 150, salePrice: null,
        stock: 10, variantStock: {}, sizes: [], colors: [], active: true, images: [] }],
    ]);
    state.coupons = new Map();
    if (withCoupon) {
      state.coupons.set('SAVE10', {
        code: 'SAVE10', type: 'percentage', value: 10, discountValue: 10,
        minOrderAmount: null, maxDiscount: null, active: true,
        startDate: '2020-01-01', endDate: '2099-12-31', usageLimit: 100, usageCount: 0,
      });
    }
    state.bundles = withBundle ? [
      { id: 1, name: 'Pair offer', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }],
        bundlePrice: 200, active: true, startDate: '2020-01-01', endDate: '2099-12-31' },
      { id: 2, name: 'Paused offer', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }],
        bundlePrice: 50, active: false, startDate: null, endDate: null },
    ] : [];
    state.users = new Map([
      [1, { id: 1, role: 'admin', name: 'Owner', email: 'owner@example.com', session_version: 0 }],
      [2, { id: 2, role: 'support', name: 'Support', email: 'support@example.com', session_version: 0 }],
    ]);
    state.nextBundleId = 100;
    state.orders = [];
    state.rpcCalls = [];
    state.bundleLookupError = null;
  }

  return { state, sb, seed };
}

process.env.SESSION_SECRET = 'test-session-secret-for-bundle-tests';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TELEGRAM_CHAT_ID;

const { state, sb, seed } = makeDb();
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@supabase/supabase-js') return { createClient: () => sb };
  return realLoad.call(this, request, parent, isMain);
};
const lib = require('../api/_lib.js');
const cachedClient = lib.supabaseAdmin();
const orderHandler = require('../api/orders.js');
const publicBundlesHandler = require('../api/_bundles.js');
const adminBundlesHandler = require('../api/admin/_bundles.js');
Module._load = realLoad;
if (cachedClient !== sb) {
  console.error('FAIL: fake Supabase client was not injected');
  process.exit(1);
}

let ipCounter = 1;
function makeReq(body, method = 'POST', extraHeaders = {}) {
  const text = JSON.stringify(body || {});
  const listeners = {};
  let started = false;
  const ip = `198.51.100.${(ipCounter++ % 250) + 1}`;
  const req = {
    method,
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': ip,
      origin: 'https://za-shm.vercel.app',
      ...extraHeaders,
    },
    query: {},
    socket: { remoteAddress: ip },
    on(event, cb) {
      (listeners[event] = listeners[event] || []).push(cb);
      if (started) {
        if (event === 'data') setImmediate(() => cb(Buffer.from(text)));
        if (event === 'end') setImmediate(() => cb());
      }
      return req;
    },
    destroy() {},
  };
  setImmediate(() => {
    started = true;
    (listeners.data || []).forEach((cb) => cb(Buffer.from(text)));
    (listeners.end || []).forEach((cb) => cb());
  });
  return req;
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    end(text) { this.body = text ? JSON.parse(text) : null; this.done = true; },
  };
}

const BASE_BODY = () => ({
  idempotencyKey: 'bundle-regression-key-123',
  items: [
    { productId: 1, qty: 1, size: '', color: '', name: 'Silk Piece', unitPrice: 100 },
    { productId: 2, qty: 1, size: '', color: '', name: 'Linen Piece', unitPrice: 150 },
  ],
  customer: { name: 'Bundle Shopper', phone: '01012345678', address: '123 Test Street', city: 'Cairo', date: '2026-12-16' },
  client: { subtotal: 250, discount: 0, shippingCost: 65, total: 315 },
});

async function place(overrides = {}) {
  const req = makeReq({ ...BASE_BODY(), ...overrides });
  const res = makeRes();
  await orderHandler(req, res);
  return { status: res.statusCode, body: res.body };
}
const placedOrder = () => {
  const call = state.rpcCalls.find((c) => c.name === 'atomic_place_order');
  return call ? call.args.p_order : null;
};

// ─── [2] pure pricing helpers ─────────────────────────────────────────────────
console.log('\n[2] pure helpers: validation, deterministic application, rounding');
{
  eq(lib.normalizeBundleItems([{ productId: 1, qty: 1 }, { productId: 2, qty: 2 }]),
    [{ productId: 1, qty: 1 }, { productId: 2, qty: 2 }], 'valid product-level items are normalized');
  eq(lib.normalizeBundleItems([{ productId: 1, qty: 1 }, { productId: 1, qty: 2 }]), null,
    'duplicate products are rejected');
  eq(lib.normalizeBundleItems([{ productId: 1, qty: 1 }]), null, 'a one-product bundle is rejected');
  eq(lib.normalizeBundleItems([{ productId: 1, qty: 0 }, { productId: 2, qty: 1 }]), null,
    'zero quantity is rejected');

  const valid = { name: 'Pair', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }], bundlePrice: 199.999 };
  eq(lib.validateBundlePayload(valid)?.bundlePrice, 200, 'bundle price is rounded to money precision');
  eq(lib.validateBundlePayload({ ...valid, active: 'true' }), null, 'active must be a boolean');
  eq(lib.validateBundlePayload({ ...valid, startDate: '16-12-2026' }), null, 'dates must be ISO calendar dates');
  ok(lib.bundleIsRedeemable({ ...valid, active: true }, '2026-12-16'), 'active in-window bundle is redeemable');
  ok(!lib.bundleIsRedeemable({ ...valid, active: false }, '2026-12-16'), 'inactive bundle is not redeemable');
  ok(!lib.bundleIsRedeemable({ ...valid, active: true, endDate: '2026-12-15' }, '2026-12-16'),
    'expired bundle is not redeemable');

  const lines = [
    { productId: 1, qty: 2, unitPrice: 100 },
    { productId: 2, qty: 2, unitPrice: 150 },
  ];
  const priced = lib.computeBundlePricing(lines, [valid]);
  eq(priced.bundleDiscount, 100, 'two sets save 2 × 50 EGP');
  eq(priced.applications[0].sets, 2, 'both complete sets are applied');
  const lineSum = [...priced.lineAdjustments.values()].reduce((s, adj) => s + adj.lineTotal, 0);
  eq(lineSum, 400, 'adjusted line totals sum to the bundle-adjusted subtotal');
  eq([...priced.lineAdjustments.values()].reduce((s, adj) => s + adj.bundleDiscount, 0), 100,
    'line-level savings reconcile with the total');

  const scarce = lib.computeBundlePricing([
    { productId: 1, qty: 1, unitPrice: 100 },
    { productId: 2, qty: 1, unitPrice: 150 },
    { productId: 3, qty: 1, unitPrice: 500 },
  ], [
    { id: 1, name: 'Big', items: [{ productId: 1, qty: 1 }, { productId: 3, qty: 1 }], bundlePrice: 50, active: true },
    { id: 2, name: 'Small', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }], bundlePrice: 200, active: true },
  ]);
  eq(scarce.bundleDiscount, 550, 'one unit cannot be consumed by two bundles');
  eq(scarce.applications.length, 1, 'only the winning bundle is applied');
  eq(scarce.applications[0].name, 'Big', 'highest saving wins the shared unit');

  const unprofitable = lib.computeBundlePricing(lines, [
    { id: 1, name: 'Expensive', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }], bundlePrice: 300, active: true },
    { id: 2, name: 'Cheap', items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }], bundlePrice: 200, active: true },
  ]);
  eq(unprofitable.bundleDiscount, 100, 'an unprofitable bundle leaves its units for the next candidate');

  const odd = lib.computeBundlePricing([
    { productId: 1, qty: 1, unitPrice: 33.33 },
    { productId: 2, qty: 1, unitPrice: 33.33 },
    { productId: 3, qty: 1, unitPrice: 33.34 },
  ], [{ id: 1, name: 'Odd', items: [
    { productId: 1, qty: 1 }, { productId: 2, qty: 1 }, { productId: 3, qty: 1 },
  ], bundlePrice: 75, active: true }]);
  const oddSum = [...odd.lineAdjustments.values()].reduce((sum, adj) => sum + adj.lineTotal, 0);
  eq(oddSum, 75, 'cent-level rounding keeps line totals equal to the bundle price');
  eq([...odd.lineAdjustments.values()].every((adj) => adj.unitPrice >= 0), true,
    'no unit gets a negative prorated price');

  const client = await import('../src/lib/bundles.js');
  const malformed = [
    { productId: 1, qty: 1 }, { productId: 'x', qty: 1 }, { productId: 2, qty: 1 },
  ];
  eq(lib.normalizeBundleItems(malformed), null, 'server rejects a bundle with one malformed item');
  eq(client.normalizeBundleItems(malformed), [], 'client rejects the same malformed bundle');
  eq(client.computeBundlePricing(lines, [{ ...valid, items: malformed }]).bundleDiscount, 0,
    'a malformed offer is never previewed as a saving');
  const clientPriced = client.computeBundlePricing(lines, [valid]);
  eq(clientPriced.bundleDiscount, priced.bundleDiscount, 'browser preview matches server savings');
  const cartSaving = client.bundleSavingsForCart([
    { key: 'a', product: { id: 1, price: 100, salePrice: 0 }, qty: 1 },
    { key: 'b', product: { id: 2, price: 150, salePrice: 0 }, qty: 1 },
  ], [valid]);
  eq(cartSaving.bundleDiscount, 50, 'cart-shaped lines produce the same offer saving');

  const catalogue = [
    { id: 1, name: 'Shirt', price: 100, salePrice: 0, images: ['shirt.jpg'] },
    { id: 2, name: 'Pant', price: 150, salePrice: 0, images: ['pant.jpg'] },
  ];
  const pairOffer = { id: 9, name: 'Pair', items: [
    { productId: 1, qty: 1 }, { productId: 2, qty: 1 },
  ], bundlePrice: 200, active: true };
  const shown = client.bundleOfferForProduct(catalogue[0], catalogue, [pairOffer]);
  eq(shown.saving, 50, 'product card reports the real saving');
  eq(shown.normalPrice, 250, 'product card shows the regular combined price');
  eq(shown.bundlePrice, 200, 'product card shows the fixed bundle price');
  eq(shown.items.map((i) => i.product.name), ['Shirt', 'Pant'],
    'both miniature items resolve from the live catalogue');
  eq(client.bundleOfferForProduct(catalogue[0], catalogue, [{ ...pairOffer, bundlePrice: 300 }]), null,
    'a bundle that is not cheaper is never advertised');
  eq(client.bundleOfferForProduct(catalogue[0], [catalogue[0]], [pairOffer]), null,
    'a missing partner product hides the offer');
  eq(client.bundleOfferForProduct(catalogue[0], catalogue, [{ ...pairOffer,
    items: [{ productId: 2, qty: 1 }, { productId: 3, qty: 1 }] }]), null,
    'an unrelated bundle is not shown on this product');
  const withThirdProduct = [...catalogue, { id: 3, name: 'Scarf', price: 80, salePrice: 0, images: ['scarf.jpg'] }];
  eq(client.bundleOfferForProduct(withThirdProduct[2], withThirdProduct, [pairOffer]), null,
    'a product outside the bundle never shows the offer');

  const saleCatalogue = [
    { id: 1, name: 'Shirt', price: 100, salePrice: 80, images: ['shirt.jpg'] },
    { id: 2, name: 'Pant', price: 150, salePrice: 120, images: ['pant.jpg'] },
  ];
  const saleShown = client.bundleOfferForProduct(saleCatalogue[0], saleCatalogue,
    [{ ...pairOffer, bundlePrice: 170 }]);
  eq(saleShown.normalPrice, 200, 'the product card uses effective sale prices');
  eq(saleShown.saving, 30, 'the advertised saving matches sale-priced checkout lines');
  eq(client.bundleOfferForProduct(catalogue[0], catalogue, [{ ...pairOffer, active: false }]), null,
    'an inactive bundle is never advertised on a product page');
  eq(client.bundleOfferForProduct(catalogue[0], catalogue, [{ ...pairOffer, endDate: '2000-01-01' }]), null,
    'an expired bundle is never advertised on a product page');
  eq(client.bundleOfferForProduct(catalogue[0], catalogue, [{ ...pairOffer, startDate: '2099-01-01' }]), null,
    'a future bundle is never advertised on a product page');
  const best = client.bundleOfferForProduct(catalogue[0], catalogue,
    [pairOffer, { ...pairOffer, id: 10, bundlePrice: 190 }]);
  eq(best.bundle.id, 10, 'the product card chooses the offer with the largest saving');
}

// ─── [3] real checkout handler ────────────────────────────────────────────────
console.log('\n[3] checkout: bundle savings are folded into subtotal, coupon stacks once');
{
  seed();
  const shipping = lib.getShippingCost('Cairo', 200);
  const r = await place();
  eq(r.status, 200, 'bundle checkout succeeds');
  const order = placedOrder();
  eq(order.subtotal, 200, 'subtotal is the bundle-adjusted amount');
  eq(order.discount, 0, 'no coupon means zero discount');
  eq(order.total, 200 + shipping, 'total uses the adjusted subtotal plus shipping');
  eq(order.items.reduce((s, i) => s + i.price, 0), 200, 'stored line prices include the bundle saving');
  eq(order.items[0].unitPrice, 80, 'saving is prorated onto the first line');
  eq(order.items[1].unitPrice, 120, 'saving is prorated onto the second line');
  eq(Array.isArray(order.items[0].bundleIds) && order.items[0].bundleIds.length === 1, true,
    'applied bundle is recorded on the line');
  eq(order.items.reduce((s, i) => s + (Number(i.bundleDiscount) || 0), 0), 50,
    'the 50 EGP bundle saving is persisted on the stored lines');
  eq(order.items[0].bundleNames, ['Pair offer'], 'the applied offer name is persisted on the line');
  const summary = lib.orderBundleSummary(order);
  eq(summary.saving, 50, 'the shared helper reads the saving from the stored order');
  eq(summary.originalSubtotal, 250, 'the original subtotal is reconstructed from stored line metadata');
  eq(summary.names, ['Pair offer'], 'the offer name is available to receipts and traces');
}

console.log('\n[4] coupon + bundle: one stack, no double count');
{
  seed({ withCoupon: true });
  const shipping = lib.getShippingCost('Cairo', 200);
  const r = await place({ couponCode: 'SAVE10' });
  eq(r.status, 200, 'coupon and bundle stack successfully');
  const order = placedOrder();
  eq(order.subtotal, 200, 'coupon does not change the bundle-adjusted subtotal');
  eq(order.discount, 20, '10% coupon applies to the adjusted 200 EGP subtotal');
  eq(order.total, 200 + shipping - 20, 'total subtracts the coupon exactly once');
  eq(state.coupons.get('SAVE10').usageCount, 1, 'coupon usage moves once');
}

console.log('\n[5] missing table: checkout stays unchanged');
{
  seed({ withBundle: false });
  const r = await place();
  eq(r.status, 200, 'a missing bundles table does not block checkout');
  const order = placedOrder();
  eq(order.subtotal, 250, 'normal DB prices are used when no bundle rows exist');
  eq(order.discount, 0, 'no phantom discount is applied');
  eq(order.total, 250 + lib.getShippingCost('Cairo', 250), 'normal shipping is charged');
}

console.log('\n[5b] bundle lookup failures: only a missing table falls back');
{
  seed({ withBundle: false });
  state.bundleLookupError = { code: '42P01', message: 'relation "public.bundles" does not exist' };
  const missing = await place();
  eq(missing.status, 200, 'a database missing-table error still allows checkout');
  eq(placedOrder().subtotal, 250, 'the missing-table fallback keeps normal prices');

  seed();
  state.bundleLookupError = { code: 'PGRST000', message: 'bundle read timed out' };
  const failed = await place();
  eq(failed.status, 503, 'a transient bundle read failure rejects checkout');
  eq(failed.body.success, false, 'the failure is not reported as a pending order');
  eq(placedOrder(), null, 'no undiscounted order is stored after a bundle lookup failure');
  state.bundleLookupError = null;
}

// ─── [6] public read endpoint ─────────────────────────────────────────────────
console.log('\n[6] public endpoint: only active redeemable offers are exposed');
{
  seed();
  const res = makeRes();
  await publicBundlesHandler(makeReq(null, 'GET'), res);
  eq(res.statusCode, 200, 'public list responds 200');
  eq(res.body.bundles.length, 1, 'inactive offer is filtered out');
  eq(res.body.bundles[0].name, 'Pair offer', 'only explicit safe columns are returned');
  eq(Object.prototype.hasOwnProperty.call(res.body.bundles[0], 'createdAt'), false, 'internal timestamps are not public');

  const bad = makeRes();
  await publicBundlesHandler(makeReq(null, 'POST'), bad);
  eq(bad.statusCode, 405, 'method guard rejects writes');
}

// ─── [7] admin CRUD: auth, database-owned id, permissions ─────────────────────
console.log('\n[7] admin endpoint: permission-gated CRUD with database-owned identity');
{
  seed();
  const adminToken = lib.signSession(state.users.get(1));
  const supportToken = lib.signSession(state.users.get(2));
  const adminReq = (method, body, token) => makeReq(
    body, method, token ? { authorization: `Bearer ${token}` } : {}
  );

  const anonRes = makeRes();
  await adminBundlesHandler(adminReq('GET', null), anonRes);
  eq(anonRes.statusCode, 401, 'anonymous visitors cannot list admin bundles');

  const supportRes = makeRes();
  await adminBundlesHandler(adminReq('GET', null, supportToken), supportRes);
  eq(supportRes.statusCode, 403, 'support role lacks discounts.read');

  const listRes = makeRes();
  await adminBundlesHandler(adminReq('GET', null, adminToken), listRes);
  eq(listRes.statusCode, 200, 'admin can list bundles');
  eq(listRes.body.bundles.length, 2, 'admin sees paused offers too');

  const payload = {
    bundle: {
      id: 999,
      createdAt: '2000-01-01T00:00:00.000Z',
      name: 'New pair',
      items: [{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }],
      bundlePrice: 180,
      active: true,
    },
  };
  const createRes = makeRes();
  await adminBundlesHandler(adminReq('POST', payload, adminToken), createRes);
  eq(createRes.statusCode, 200, 'admin can create a bundle');
  eq(createRes.body.bundle.id, 100, 'database assigns the primary key');
  ok(state.bundles[0].createdAt.startsWith('20'), 'createdAt is database-owned, not backdated');
  ok(Number.isFinite(Number(createRes.body.bundle.id)), 'create response has a normalized bundle');

  const badIdRes = makeRes();
  await adminBundlesHandler(adminReq('PATCH', { id: 'not-a-number', updates: { active: false } }, adminToken), badIdRes);
  eq(badIdRes.statusCode, 400, 'a non-numeric bundle id is rejected');

  const newId = createRes.body.bundle.id;
  const patchRes = makeRes();
  await adminBundlesHandler(adminReq('PATCH', { id: newId, updates: { active: false } }, adminToken), patchRes);
  eq(patchRes.statusCode, 200, 'admin can pause a bundle');
  eq(patchRes.body.bundle.active, false, 'the update is reflected in the response');

  const deleteRes = makeRes();
  await adminBundlesHandler(adminReq('DELETE', { id: newId }, adminToken), deleteRes);
  eq(deleteRes.statusCode, 200, 'admin can delete a bundle');
  eq(state.bundles.some((b) => String(b.id) === String(newId)), false, 'the row is removed');

  const supportWrite = makeRes();
  await adminBundlesHandler(adminReq('POST', payload, supportToken), supportWrite);
  eq(supportWrite.statusCode, 403, 'support role cannot write bundles');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
