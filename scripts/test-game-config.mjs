/**
 * Behaviour tests for the simplified game pause config enforced in
 * /api/coupons/validate. The old product/category targeting is gone: a game
 * code works on every product, and the only switch is pause/run for the whole
 * game.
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
  usageLimit: 1,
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
  eq(pool.DEFAULT_GAME_CONFIG, { enabled: true },
    'default game config only carries the live/paused switch');
  const off = pool.parseGameConfigRow({ description: pool.serializeGameConfig({ enabled: false }) });
  eq(off, { enabled: false }, 'config round-trips the enabled flag');
  const on = pool.parseGameConfigRow({ description: pool.serializeGameConfig({ enabled: true }) });
  eq(on, { enabled: true }, 'config round-trips a live game');
  const legacy = pool.parseGameConfigRow({
    description: pool.GAME_CONFIG_DESCRIPTION + '\n' + JSON.stringify({
      enabled: false, scope: 'products', productIds: [7], categories: ['Dresses'],
    }),
  });
  eq(legacy, { enabled: false }, 'legacy targeting keys are ignored, only enabled survives');
  eq(pool.parseGameConfigRow({ description: 'ZASHM_GAME:config:v1\n{broken' }),
    pool.DEFAULT_GAME_CONFIG, 'corrupt JSON falls back to default config');
  eq(pool.parseGameConfigRow({ description: 'ZASHM_GAME:available:aaaaaaaaaaaa' }),
    pool.DEFAULT_GAME_CONFIG, 'pool rows never parse as config');
  eq(typeof pool.gameCouponAppliesToProduct, 'undefined',
    'product/category targeting helper was removed');
  ok(!/scope|productIds|categories/.test(pool.serializeGameConfig({ enabled: false, scope: 'products', productIds: [1] })),
    'serialized config contains no targeting fields');
}

console.log('\n[2] /api/coupons/validate enforces whole-game pause only');
{
  reset();
  state.coupons.set('PLAYABCD2345', gameCoupon());

  const live = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(live.status, 200, 'default config validates the game coupon');
  eq(live.body.valid, true, 'default config returns valid');
  eq(live.body.discount.type, 'percentage', 'percentage game coupon keeps its type');

  setConfig({ enabled: false });
  const paused = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(paused.body.valid, false, 'paused game rejects the code immediately');
  ok(typeof paused.body.error === 'string' && paused.body.error.length > 0, 'pause returns a generic error');

  // Old stored targeting must no longer limit which products can redeem a game code.
  const legacyScoped = {
    id: 5000,
    code: pool.GAME_CONFIG_CODE,
    active: false,
    description: pool.GAME_CONFIG_DESCRIPTION + '\n' + JSON.stringify({
      enabled: true, scope: 'products', productIds: [999], categories: [],
    }),
  };
  state.coupons.set(pool.GAME_CONFIG_CODE, legacyScoped);
  const anyProduct = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 2, category: 'Shoes' }],
  });
  eq(anyProduct.body.valid, true, 'game code works on any product even with legacy targeting stored');
  ok(!JSON.stringify(anyProduct.body).includes('productIds'), 'old targeting internals never leak in the response');

  // Fixed-amount game codes validate with the same single-use rules.
  state.coupons.set('PLAYFIXED234', gameCoupon({
    code: 'PLAYFIXED234', type: 'fixed', value: 100, discountValue: 100, minOrderAmount: 500, maxDiscount: null,
  }));
  setConfig({ enabled: true });
  const fixed = await validate({ code: 'PLAYFIXED234', subtotal: 700, items: [{ productId: 2 }] });
  eq(fixed.body.valid, true, 'fixed-amount game code validates');
  eq(fixed.body.discount.type, 'fixed', 'fixed type is passed through to the bag');
  eq(fixed.body.discount.value, 100, 'fixed amount is passed through to the bag');
  eq((await validate({ code: 'PLAYFIXED234', subtotal: 400, items: [{ productId: 2 }] })).body.valid, false,
    'minimum order amount still applies to fixed game codes');

  // Normal coupons are never affected by game config.
  state.coupons.set('SAVE10', couponRow());
  setConfig({ enabled: false });
  const normal = await validate({
    code: 'SAVE10', subtotal: 500, items: [{ productId: 2, category: 'Shoes' }],
  });
  eq(normal.body.valid, true, 'pausing the game leaves normal coupons working');

  // A config read failure fails closed (never silently reverts to live).
  setConfig({ enabled: true });
  state.failConfig = true;
  const failed = await validate({
    code: 'PLAYABCD2345', subtotal: 500, items: [{ productId: 1, category: 'Dresses' }],
  });
  eq(failed.body.valid, false, 'config lookup error fails closed for game codes');
  ok(/Could not validate/.test(failed.body.error || ''), 'config lookup error asks the shopper to retry');
  state.failConfig = false;
}

console.log(`\ngame-config: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
