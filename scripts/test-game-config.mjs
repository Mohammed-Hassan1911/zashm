/**
 * Behaviour tests for the game-discount pause + product/category targeting
 * enforced in /api/coupons/validate (and shared with /api/orders and /api/game).
 *
 *   node scripts/test-game-config.mjs
 *
 * Drives the REAL api/coupons/validate.js handler with the REAL api/_lib.js
 * coupon rules against a fake Supabase client, so validation behaviour matches
 * what shoppers and checkout see.
 */
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import Module from 'node:module';

const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
function ok(value, label) {
  if (value) { pass += 1; if (process.env.VERBOSE) console.log(`  ok  ${label}`); }
  else { fail += 1; console.log(`  FAIL ${label}`); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, `${label}${a === e ? '' : `\n       expected ${e}\n       actual   ${a}`}`);
}

process.env.SESSION_SECRET = 'test-session-secret-for-game-config';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

// ─── Fake Supabase client ───────────────────────────────────────────────────
const state = { coupons: new Map(), products: new Map(), failCoupons: false, failConfig: false };

function query(table) {
  const q = { _eq: null, _in: null, _limit: null };
  q.select = () => q;
  q.eq = (col, val) => { q._eq = { col, val }; return q; };
  q.in = (col, vals) => { q._in = { col, vals: vals.map(Number) }; return q; };
  q.limit = (n) => { q._limit = n; return q; };
  const rows = () => {
    if (table === 'coupons') {
      if (state.failCoupons) return null;
      let list = [...state.coupons.values()];
      if (q._eq) list = list.filter((r) => String(r[q._eq.col]) === String(q._eq.val));
      return list;
    }
    if (table === 'products_public') {
      let list = [...state.products.values()];
      if (q._in) {
        const ids = new Set(q._in.vals);
        list = list.filter((p) => ids.has(Number(p[q._in.col])));
      }
      return list;
    }
    return [];
  };
  const result = () => {
    if (state.failCoupons && table === 'coupons') return { data: null, error: { code: 'XX000' } };
    if (state.failConfig && table === 'coupons' && q._eq && q._eq.col === 'code' &&
        q._eq.val === pool.GAME_CONFIG_CODE) {
      return { data: null, error: { code: 'XX000' } };
    }
    const list = rows() || [];
    const sliced = q._limit ? list.slice(0, q._limit) : list;
    return { data: JSON.parse(JSON.stringify(sliced)), error: null };
  };
  q.maybeSingle = async () => {
    const r = result();
    if (r.error) return r;
    return { data: r.data[0] || null, error: null };
  };
  q.then = (onFulfilled, onRejected) => Promise.resolve(result()).then(onFulfilled, onRejected);
  return q;
}

const sb = {
  from: (table) => query(table),
  async rpc(name) {
    if (name === 'zshm_rate_limit') {
      return { data: { allowed: true, count: 0, remaining: 10, resetIn: 60 }, error: null };
    }
    return { data: null, error: { code: 'UNEXPECTED_RPC' } };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@supabase/supabase-js') return { createClient: () => sb };
  return originalLoad.call(this, request, parent, isMain);
};
const lib = require('../api/_lib.js');
lib.supabaseAdmin();
const couponHandler = require('../api/coupons/validate.js');
const pool = require('../api/_game-pool.js');
Module._load = originalLoad;

const couponRow = (over = {}) => ({
  code: 'SAVE10',
  type: 'percentage',
  value: 10,
  discountValue: 10,
  minOrderAmount: null,
  maxDiscount: null,
  active: true,
  startDate: '2020-01-01',
  endDate: '2099-12-31',
  usageLimit: 100,
  usageCount: 0,
  description: '',
  ...over,
});

const gameCoupon = (over = {}) => couponRow({
  code: 'PLAYABCD2345',
  usageLimit: 1000000,
  description: 'ZASHM_GAME:available:aaaaaaaaaaaa',
  ...over,
});

function setConfig(cfg) {
  state.coupons.set(pool.GAME_CONFIG_CODE, {
    id: 5000,
    code: pool.GAME_CONFIG_CODE,
    type: 'percentage',
    value: 1,
    discountValue: 1,
    active: false,
    startDate: '2020-01-01',
    endDate: '2099-12-31',
    usageLimit: 1,
    usageCount: 0,
    minOrderAmount: 0,
    maxDiscount: null,
    description: pool.serializeGameConfig(cfg),
  });
}

function reset() {
  state.coupons.clear();
  state.products.clear();
  state.failCoupons = false;
  state.failConfig = false;
  state.products.set(1, { id: 1, category: 'Dresses' });
  state.products.set(2, { id: 2, category: 'Shoes' });
}

let ipCounter = 1;
function makeReq(body) {
  const text = JSON.stringify(body);
  const req = new EventEmitter();
  req.method = 'POST';
  req.headers = {
    'content-type': 'application/json',
    origin: 'https://za-shm.vercel.app',
    'cf-connecting-ip': `198.51.100.${(ipCounter++ % 200) + 1}`,
  };
  req.socket = { remoteAddress: req.headers['cf-connecting-ip'] };
  req.query = {};
  req.destroy = () => {};
  setImmediate(() => {
    req.emit('data', Buffer.from(text));
    req.emit('end');
  });
  return req;
}

async function validate(body) {
  const req = makeReq(body);
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return this.headers[String(k).toLowerCase()]; },
    end(text) { this.body = text ? JSON.parse(text) : null; this.done = true; },
  };
  await couponHandler(req, res);
  return { status: res.statusCode, body: res.body };
}

console.log('\n[1] shared config helpers');
{
  eq(pool.DEFAULT_GAME_CONFIG, { enabled: true, scope: 'all', productIds: [], categories: [] },
    'default game config is live across all products');
  const cfg = { enabled: false, scope: 'products', productIds: [7, 7, 0, 'x', 11], categories: ['Dresses'] };
  const parsed = pool.parseGameConfigRow({ description: pool.serializeGameConfig(cfg) });
  eq(parsed, { enabled: false, scope: 'products', productIds: [7, 11], categories: ['Dresses'] },
    'config round-trips and normalizes ids');
  eq(pool.parseGameConfigRow({ description: 'ZASHM_GAME:config:v1\n{broken' }),
    pool.DEFAULT_GAME_CONFIG, 'corrupt JSON falls back to default config');
  eq(pool.parseGameConfigRow({ description: 'ZASHM_GAME:available:aaaaaaaaaaaa' }),
    pool.DEFAULT_GAME_CONFIG, 'pool rows never parse as config');

  const all = { enabled: true, scope: 'all', productIds: [], categories: [] };
  eq(pool.gameCouponAppliesToProduct(all, { id: 1, category: 'Dresses' }), true, 'all scope applies everywhere');
  const prod = { enabled: true, scope: 'products', productIds: [1], categories: [] };
  eq(pool.gameCouponAppliesToProduct(prod, { id: 1, category: 'Dresses' }), true, 'product scope matches listed id');
  eq(pool.gameCouponAppliesToProduct(prod, { id: 2, category: 'Dresses' }), false, 'product scope rejects unlisted id');
  eq(pool.gameCouponAppliesToProduct(prod, { id: 1, category: 'Shoes' }, 'Shoes'), true, 'product scope ignores category');
  const cats = { enabled: true, scope: 'categories', productIds: [], categories: ['dresses'] };
  eq(pool.gameCouponAppliesToProduct(cats, { id: 2, category: 'Dresses' }), true, 'category scope is case-insensitive');
  eq(pool.gameCouponAppliesToProduct(cats, { id: 1, category: 'Shoes' }), false, 'category scope rejects other categories');
  eq(pool.gameCouponAppliesToProduct({ enabled: true, scope: 'categories', productIds: [], categories: [] }, { id: 1, category: 'Dresses' }),
    false, 'empty category list never matches');
}

console.log('\n[2] /api/coupons/validate enforces pause and targeting');
{
  reset();
  state.coupons.set('PLAYABCD2345', gameCoupon());

  const live = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(live.status, 200, 'default config validates the game coupon');
  eq(live.body.valid, true, 'default config returns valid');

  setConfig({ enabled: false, scope: 'all', productIds: [], categories: [] });
  const paused = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(paused.body.valid, false, 'paused game rejects the code immediately');
  ok(typeof paused.body.error === 'string' && paused.body.error.length > 0, 'pause returns a generic error');

  setConfig({ enabled: true, scope: 'products', productIds: [1], categories: [] });
  eq((await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Shoes' }],
  })).body.valid, true, 'targeted product validates even if client category differs');
  const notTargeted = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 2, category: 'Dresses' }],
  });
  eq(notTargeted.body.valid, false, 'unlisted product is rejected using the DB category');
  ok(/not valid for the selected products/.test(notTargeted.body.error || ''), 'product-scope refusal explains the scope');

  const mixed = await validate({
    code: 'PLAYABCD2345', subtotal: 500,
    items: [{ productId: 2, category: 'Dresses' }, { productId: 1, category: 'Shoes' }],
  });
  eq(mixed.body.valid, true, 'one targeted item keeps the game coupon valid');

  setConfig({ enabled: true, scope: 'categories', categories: ['Dresses'], productIds: [] });
  eq((await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1 }],
  })).body.valid, true, 'targeted category validates');
  eq((await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 2 }],
  })).body.valid, false, 'other category is rejected');

  // Normal coupons are never affected by game config.
  state.coupons.set('SAVE10', couponRow());
  setConfig({ enabled: false, scope: 'products', productIds: [999], categories: [] });
  const normal = await validate({
    code: 'SAVE10', subtotal: 500, items: [{ productId: 2, category: 'Shoes' }],
  });
  eq(normal.body.valid, true, 'pausing the game leaves normal coupons working');

  // Missing items (legacy caller) defers scope until checkout.
  setConfig({ enabled: true, scope: 'products', productIds: [1], categories: [] });
  eq((await validate({ code: 'PLAYABCD2345', subtotal: 500 })).body.valid, true,
    'validation without cart items defers scope to checkout');

  // Any billable response marks the config row hidden from the public payload.
  ok(!JSON.stringify(live.body).includes('productIds'), 'config internals never leak in the response');

  // A config read failure fails closed (never silently reverts to live/all).
  setConfig({ enabled: true, scope: 'categories', categories: ['Dresses'], productIds: [] });
  state.failConfig = true;
  const failed = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(failed.body.valid, false, 'config lookup error fails closed for game codes');
  ok(/Could not validate/.test(failed.body.error || ''), 'config lookup error asks the shopper to retry');
  state.failConfig = false;

  // A catalogue lookup failure also fails closed for scoped codes.
  state.failCoupons = false;
  setConfig({ enabled: true, scope: 'categories', categories: ['Dresses'], productIds: [] });
  const originalProducts = new Map(state.products);
  state.products.clear();
  eq((await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  })).body.valid, false, 'missing catalogue product never trusts the client category');
  state.products = originalProducts;
}

console.log(`\ngame-config: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
