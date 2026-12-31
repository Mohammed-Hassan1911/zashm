/**
 * Behaviour + contract tests for the admin "Game Discounts" pool.
 * Exercises api/admin/_game-coupons.js and api/admin/coupons.js dispatch
 * against an in-memory coupons/orders table.
 *
 *   node scripts/test-game-coupons.mjs
 */
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createFakeDb } = require('./lib/fake-game-db.cjs');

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

const db = createFakeDb();
const libPath = require.resolve('../api/_lib.js');
const poolPath = require.resolve('../api/_game-pool.js');

const fakeLib = {
  json: (res, status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  },
  applyCors: () => {},
  handleOptions: (req, res) => { res.statusCode = 204; res.end(); },
  readBody: (req, maxBytes) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > maxBytes) reject(Object.assign(new Error('Too large'), { status: 413 })); else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
  }),
  clientIp: () => '127.0.0.1',
  rateLimitShared: async () => ({ allowed: true, remaining: 100, resetIn: 60, degraded: false }),
  tooMany: (res, resetIn) => { res.statusCode = 429; res.end(JSON.stringify({ error: 'Too many requests', resetIn })); },
  requirePerm: async (req, res, perm) => {
    const perms = String((req.headers && req.headers['x-test-perms']) || '').split(',');
    if (perms.includes(perm)) return { userId: 1, role: 'admin' };
    fakeLib.json(res, 403, { error: 'Forbidden' });
    return null;
  },
  supabaseAdmin: () => db,
  cairoDateString: () => '2026-12-25',
};

require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, children: [], paths: [], exports: fakeLib };
const pool = require('../api/_game-pool.js');
require.cache[poolPath] = { id: poolPath, filename: poolPath, loaded: true, children: [], paths: [], exports: pool };

const handler = require('../api/admin/_game-coupons.js');
const adminCoupons = require('../api/admin/coupons.js');

class Res {
  constructor() { this.statusCode = 200; this.headers = {}; this.body = ''; }
  setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; }
  end(body) { this.body = body === undefined ? '' : String(body); }
  get json() { try { return JSON.parse(this.body); } catch { return {}; } }
}

async function call(body, { method = 'POST', perms = 'discounts.read,discounts.write', query = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.query = query;
  req.headers = { 'content-type': 'application/json', 'x-test-perms': perms };
  const res = new Res();
  const p = handler(req, res);
  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    setImmediate(() => {
      req.emit('data', Buffer.from(JSON.stringify(body || {})));
      req.emit('end');
    });
  }
  await p;
  return res;
}

console.log('\n[1] code generator and pool contract');
{
  const crypto = require('node:crypto');
  const codes = new Set();
  for (let i = 0; i < 200; i += 1) {
    const code = pool.randomGameCode(crypto);
    ok(pool.GAME_CODE_RE.test(code), 'generated code matches PLAYXXXXXXXX');
    codes.add(code);
  }
  eq(codes.size, 200, '200 generated codes are unique');
  eq(pool.parsePoolDescription('ZASHM_GAME:available:aaaaaaaaaaaa'), { state: 'available', batch: 'aaaaaaaaaaaa' }, 'parses available tag');
  eq(pool.parsePoolDescription('ZASHM_GAME:assigned:bbbbbbbbbbbb'),
    { state: 'assigned', batch: 'bbbbbbbbbbbb', visitorHash: null, assignedAt: null }, 'parses legacy assigned tag');
  eq(pool.parsePoolDescription('ZASHM_GAME:assigned:bbbbbbbbbbbb:0123456789ab'),
    { state: 'assigned', batch: 'bbbbbbbbbbbb', visitorHash: '0123456789ab', assignedAt: null },
    'parses legacy visitor-bound assigned tag without a hold timestamp');
  const stamp = 1798738000000;
  const tagged = pool.assignedDescription('bbbbbbbbbbbb', '0123456789ab', stamp);
  eq(tagged, 'ZASHM_GAME:assigned:bbbbbbbbbbbb:1798738000000:0123456789ab',
    'builds timestamped visitor-bound assigned tag');
  eq(pool.parsePoolDescription(tagged),
    { state: 'assigned', batch: 'bbbbbbbbbbbb', visitorHash: '0123456789ab', assignedAt: stamp },
    'parses timestamped visitor-bound assigned tag');
  eq(pool.assignedDescription('bbbbbbbbbbbb', '0123456789ab'), 'ZASHM_GAME:assigned:bbbbbbbbbbbb:0123456789ab',
    'legacy tag builder stays compatible when no timestamp is passed');
  eq(pool.parsePoolDescription('ZASHM_GAME:assigned:bbbbbbbbbbbb:1798738000000:bad'),
    null, 'rejects malformed assigned timestamps/hashes');
  ok(pool.GAME_REWARD_HOLD_MS === 24 * 60 * 60 * 1000, 'reward hold window is 24 hours');
  ok(!pool.assignedHoldExpired({ state: 'assigned', assignedAt: stamp }, stamp + 60 * 1000),
    'fresh reward hold is active');
  ok(pool.assignedHoldExpired({ state: 'assigned', assignedAt: stamp }, stamp + pool.GAME_REWARD_HOLD_MS),
    'reward hold expires exactly at the hold window');
  ok(pool.assignedHoldExpired({ state: 'assigned', assignedAt: null }, stamp),
    'legacy assigned rows without a timestamp are treated as expired');
  eq(pool.parsePoolDescription('SAVE10'), null, 'ignores normal discount codes');
  eq(handler._test.validateBatchInput({ value: 10 }).type, 'percentage', 'discount type defaults to percentage');
  eq(handler._test.validateBatchInput({ value: 10 }).mode, 'replace', 'batch mode defaults to Replace so new codes are distributed first');
  eq(handler._test.validateBatchInput({ type: 'fixed', value: 100 }).type, 'fixed', 'fixed-amount discounts are accepted');
  eq(handler._test.validateBatchInput({ type: 'fixed', value: 100 }).value, 100, 'fixed amount value is kept in EGP');
  eq(handler._test.validateBatchInput({ type: 'bogus', value: 10 }), null, 'unknown discount type is rejected');
  eq(handler._test.validateBatchInput({ percentage: 10, mode: 'add' }).mode, 'add', 'Add can be chosen explicitly as a backup');
  eq(pool.GAME_CODE_USE_LIMIT, 1, 'each game code is single-use');
  eq(pool.LOW_STOCK_RATIO, 0.1, 'low-stock warning triggers at 10% of the latest batch remaining');
  eq(handler._test.MAX_PER_BATCH, 500, 'a batch can generate up to 500 codes');
  eq(handler._test.MAX_AVAILABLE_POOL, 1000, 'up to 1000 ready codes can be available at once');
  ok(handler._test.validateBatchInput({ percentage: 10, count: 500 }), '500-code batch is accepted');
  eq(handler._test.validateBatchInput({ percentage: 10, count: 501 }), null, 'more than 500 codes per batch is rejected');
  ok(handler._test.validateBatchInput({ type: 'fixed', value: 100, count: 100 }), 'fixed EGP batch is accepted');
}

console.log('\n[2] authorization');
{
  eq((await call({}, { method: 'GET', perms: '' })).statusCode, 403, 'GET requires discounts.read');
  eq((await call({ percentage: 10 }, { perms: 'discounts.read' })).statusCode, 403, 'generate requires discounts.write');
  eq((await call({ id: 1, active: false }, { method: 'PATCH', perms: 'discounts.read' })).statusCode, 403, 'pause requires discounts.write');
  eq((await call({ id: 1 }, { method: 'DELETE', perms: 'discounts.read' })).statusCode, 403, 'delete requires discounts.write');
  eq((await call({ action: 'clear' }, { perms: 'discounts.read' })).statusCode, 403, 'clear old codes requires discounts.write');
  eq((await call({}, { method: 'GET' })).statusCode, 200, 'discounts.read can list the pool');
}

console.log('\n[3] batch generation and validation');
{
  const bad = [
    { percentage: 0, count: 100 },
    { percentage: 101, count: 100 },
    { percentage: 10.123, count: 100 },
    { percentage: 10, count: 0 },
    { percentage: 10, count: 501 },
    { percentage: 10, count: 100, startDate: '2026-12-30', endDate: '2026-12-01' },
    { percentage: 10, count: 100, endDate: 'bad-date' },
    { type: 'fixed', value: 0, count: 100 },
    { type: 'fixed', value: -5, count: 100 },
    { type: 'fixed', value: '', count: 100 },
    { type: 'fixed', value: 100.123, count: 100 },
  ];
  for (const input of bad) {
    eq((await call(input)).statusCode, 422, `rejects ${JSON.stringify(input)}`);
  }
  const empty = await call({}, { method: 'GET' });
  eq(empty.json.stats.outOfStock, true, 'an empty pool is reported as out of stock so the dashboard warns');
  const res = await call({ percentage: 12.5, count: 100, startDate: '2026-12-25', endDate: '2027-01-24' });
  eq(res.statusCode, 200, 'generates a 100-code batch');
  eq(res.json.createdCount, 100, 'createdCount is 100');
  eq(new Set(res.json.codes).size, 100, 'all 100 codes are unique');
  eq(res.json.stats.available, 100, 'stats reports 100 ready codes');
  const rows = db.tables.coupons;
  eq(rows.length, 100, '100 coupon rows were inserted');
  ok(rows.every((r) => r.type === 'percentage' && r.value === 12.5 && r.discountValue === 12.5), 'all codes share the owner percentage');
  ok(rows.every((r) => r.usageLimit === 1 && r.usageCount === 0 && r.active === true),
    'all codes are single-use and active');
  ok(res.json.stats.lowStock === false && res.json.stats.outOfStock === false && res.json.stats.lowStockAt === 10 && res.json.stats.latestReady === 100,
    'fresh 100-code batch reports 100 ready, threshold 10 and no warning');
  ok(rows.every((r) => /^ZASHM_GAME:available:[a-f0-9]{12}$/.test(r.description)), 'all codes carry the available pool tag');
}

console.log('\n[4] new batch rotation by default, Add backup and the 1000-code cap');
{
  // A newly generated batch starts distribution from its codes and pauses the
  // old ready pool by default.
  const rotated = await call({ percentage: 15, count: 500 });
  eq(rotated.statusCode, 200, 'new batch succeeds with default rotation');
  eq(rotated.json.deactivated, 100, 'default rotation pauses old ready codes');
  eq(rotated.json.stats.available, 500, 'new batch is the only ready pool by default');
  eq(db.tables.coupons.filter((r) => r.active === false).length, 100, 'old rows kept inactive for history (no destructive delete)');

  const added = await call({ percentage: 12, count: 400, mode: 'add' });
  eq(added.statusCode, 200, 'explicit Add succeeds');
  eq(added.json.deactivated, 0, 'Add pauses no old codes');
  eq(added.json.stats.available, 900, 'old 500 + new 400 are ready');

  const fill = await call({ percentage: 12, count: 100, mode: 'add' });
  eq(fill.statusCode, 200, 'Add can grow the pool to 1000 ready codes');
  eq(fill.json.stats.available, 1000, '1000 ready codes are available');

  const tooMany = await call({ percentage: 15, count: 1, mode: 'add' });
  eq(tooMany.statusCode, 409, 'Add cannot exceed the 1000-code available cap');

  const replace = await call({ percentage: 10, count: 500, mode: 'replace' });
  eq(replace.statusCode, 200, 'explicit Replace succeeds');
  eq(replace.json.deactivated, 1000, 'all old ready batches were paused');
  eq(replace.json.stats.available, 500, 'new batch is the only ready pool');
  eq(db.tables.coupons.filter((r) => r.active === false).length, 1100, 'old rows kept inactive for history (no destructive delete)');
}

console.log('\n[5] pause, resume, single-use stats and safe deletion');
{
  const list = await call({}, { method: 'GET' });
  const ready = list.json.coupons.filter((r) => /^ZASHM_GAME:available:/.test(r.description) && r.active);
  eq(ready.length, 500, 'GET returns 500 ready codes after the last rotation');

  const nonGame = { id: 999, code: 'SAVE10', description: 'Summer promo', active: true, usageCount: 0, usageLimit: 1 };
  db.tables.coupons.unshift(nonGame);
  eq((await call({ id: 999, active: false }, { method: 'PATCH' })).statusCode, 404, 'cannot mutate a normal discount through game routes');
  eq((await call({ id: 999 }, { method: 'DELETE' })).statusCode, 404, 'cannot delete a normal discount through game routes');

  const target = ready[0];
  eq((await call({ id: target.id, active: false }, { method: 'PATCH' })).statusCode, 200, 'pause succeeds');
  eq((await call({}, { method: 'GET' })).json.stats.available, 499, 'paused code leaves the ready pool');
  eq((await call({ id: target.id, active: true }, { method: 'PATCH' })).statusCode, 200, 'resume succeeds');

  const mutate = (id, patch) => Object.assign(db.tables.coupons.find((r) => r.id === id), patch);
  const assignedBatch = ready[1].description.slice('ZASHM_GAME:available:'.length);
  mutate(ready[1].id, { description: pool.assignedDescription(assignedBatch, '0123456789ab', Date.now()) });
  eq((await call({ id: ready[1].id }, { method: 'DELETE' })).statusCode, 409, 'assigned code cannot be deleted');

  mutate(ready[2].id, { usageCount: 1 });
  eq((await call({ id: ready[2].id }, { method: 'DELETE' })).statusCode, 409, 'single-use code used at checkout cannot be deleted');

  const statsUsed = (await call({}, { method: 'GET' })).json.stats;
  eq(statsUsed.available, 498, 'single-use code leaves the ready pool once used');
  eq(statsUsed.assigned, 1, 'code given to a winner is counted separately');
  eq(statsUsed.redeemed, 1, 'single used code counts as used up');

  const inOrder = ready[3];
  db.tables.orders.push({ id: 'ZSH-TEST', discountCode: inOrder.code, status: 'Pending' });
  eq((await call({ id: inOrder.id }, { method: 'DELETE' })).statusCode, 409, 'code used by an open order cannot be deleted');

  eq((await call({ id: target.id }, { method: 'DELETE' })).statusCode, 200, 'unused ready code can be deleted');
  const statsAfter = (await call({}, { method: 'GET' })).json.stats;
  eq(statsAfter.available, 497, 'ready pool reflects the deleted code');
  eq(statsAfter.assigned, 1, 'legacy assigned code stays counted');
  eq(statsAfter.redeemed, 1, 'used single-use code stays counted');
}

console.log('\n[6] low-stock warning at 10% remaining and newer batch priority');
{
  db.tables.coupons.length = 0;
  db.tables.orders.length = 0;
  const batch = await call({ percentage: 10, count: 100 });
  eq(batch.statusCode, 200, 'fresh 100-code batch generated');
  const batchRows = db.tables.coupons.filter((r) => /^ZASHM_GAME:available:/.test(r.description));
  eq(batchRows.length, 100, '100 ready single-use rows exist');

  // Simulate 90 redemptions: 10 ready remain, which is the 10% warning line.
  for (const row of batchRows.slice(0, 89)) row.usageCount = 1;
  let stats = (await call({}, { method: 'GET' })).json.stats;
  eq(stats.available, 11, '11 codes remain ready after 89 uses');
  eq(stats.latestReady, 11, 'latest batch reports 11 ready codes');
  eq(stats.redeemed, 89, '89 codes counted as used');
  eq(stats.lowStock, false, 'no warning while more than 10% remain');
  eq(stats.outOfStock, false, 'pool is not out of stock');

  batchRows[89].usageCount = 1;
  stats = (await call({}, { method: 'GET' })).json.stats;
  eq(stats.available, 10, '10 codes remain ready after 90 uses');
  eq(stats.latestReady, 10, 'latest batch reports 10 ready codes');
  eq(stats.lowStockAt, 10, 'warning threshold is 10 for a 100-code batch');
  eq(stats.lowStock, true, 'low-stock warning fires at 10 remaining');
  eq(stats.outOfStock, false, 'still not out of stock while 10 remain');

  for (const row of batchRows.slice(90)) row.usageCount = 1;
  stats = (await call({}, { method: 'GET' })).json.stats;
  eq(stats.available, 0, 'no ready codes remain after all 100 uses');
  eq(stats.outOfStock, true, 'out-of-stock alert fires when none remain');
  eq(stats.lowStock, false, 'low-stock flag yields to the stronger out-of-stock alert');

  // A fresh batch clears the warning; old redeemed rows stay active for history
  // but must not skew the newest batch's 10% threshold.
  const next = await call({ percentage: 10, count: 50 });
  eq(next.statusCode, 200, 'replacement batch generated');
  eq(next.json.deactivated, 100, 'replace retires every old available row, including used legacy shared rows');
  eq(next.json.stats.available, 50, 'new batch starts with 50 ready codes');
  eq(next.json.stats.latestReady, 50, 'latest batch reports 50 ready codes');
  eq(next.json.stats.redeemed, 100, 'old redeemed history is preserved');
  eq(next.json.stats.lowStockAt, 5, 'threshold is based on the newest batch only');
  eq(next.json.stats.lowStock, false, 'warning clears after generating a new batch');
  eq(next.json.stats.outOfStock, false, 'out-of-stock clears after generating a new batch');
}

console.log('\n[6a] expired unused holds return to the available pool');
{
  const now = 1800000000000;
  db.tables.coupons.length = 0;
  db.tables.coupons.push(
    { id: 1, code: 'PLAYEXPIRED1', active: true, description: pool.assignedDescription('aaaaaaaaaaaa', '0123456789ab', now - pool.GAME_REWARD_HOLD_MS - 1), usageCount: 0, usageLimit: 1 },
    { id: 2, code: 'PLAYFRESH234', active: true, description: pool.assignedDescription('aaaaaaaaaaaa', '0123456789ac', now - 1000), usageCount: 0, usageLimit: 1 },
    { id: 3, code: 'PLAYUSED2345', active: true, description: pool.assignedDescription('aaaaaaaaaaaa', '0123456789ad', now - pool.GAME_REWARD_HOLD_MS - 1), usageCount: 1, usageLimit: 1 },
    { id: 4, code: 'PLAYLEGACY23', active: true, description: 'ZASHM_GAME:assigned:aaaaaaaaaaaa:0123456789ae', usageCount: 0, usageLimit: 1 },
  );
  const released = await pool.releaseExpiredRewards(db, now);
  eq(released, 2, 'only expired unused assigned rows are released');
  eq(db.tables.coupons.find((r) => r.code === 'PLAYEXPIRED1').description, 'ZASHM_GAME:available:aaaaaaaaaaaa',
    'expired reward returns to its batch as available');
  eq(db.tables.coupons.find((r) => r.code === 'PLAYLEGACY23').description, 'ZASHM_GAME:available:aaaaaaaaaaaa',
    'legacy untimestamped assigned reward is recycled');
  eq(db.tables.coupons.find((r) => r.code === 'PLAYFRESH234').description.startsWith('ZASHM_GAME:assigned:'),
    true, 'fresh hold stays assigned to its winner');
  eq(db.tables.coupons.find((r) => r.code === 'PLAYUSED2345').description.startsWith('ZASHM_GAME:assigned:'),
    true, 'used reward is never recycled');
  const again = await pool.releaseExpiredRewards(db, now);
  eq(again, 0, 'releasing again is a no-op');
}

console.log('\n[6b] fixed-amount batch and clearing all old codes');
{
  db.tables.coupons.length = 0;
  db.tables.orders.length = 0;
  const fixed = await call({ type: 'fixed', value: 100, count: 3, minOrderAmount: 500, maxDiscount: 80 });
  eq(fixed.statusCode, 200, 'fixed-amount batch generated');
  eq(fixed.json.createdCount, 3, 'three fixed codes created');
  const fixedRows = db.tables.coupons.filter((r) => /^ZASHM_GAME:available:/.test(r.description));
  ok(fixedRows.every((r) => r.type === 'fixed' && r.value === 100 && r.discountValue === 100),
    'all fixed codes store type=fixed and value/discountValue=100');
  ok(fixedRows.every((r) => r.minOrderAmount === 500 && r.maxDiscount === 80),
    'min order and max discount are stored on fixed codes');

  db.tables.orders.push({ id: 'ZSH-OPEN', status: 'Pending', discountCode: fixed.json.codes[0] });
  const clear = await call({ action: 'clear' });
  eq(clear.statusCode, 200, 'clear old codes succeeds');
  eq(clear.json.deleted, 2, 'unreferenced old codes are deleted');
  eq(clear.json.kept, 1, 'code tied to a non-cancelled order is kept');
  const keptRow = db.tables.coupons.find((r) => r.code === fixed.json.codes[0]);
  ok(Boolean(keptRow), 'open-order code still exists (coupon invariant)');
  eq(keptRow.active, false, 'kept open-order code is paused so it cannot be handed out');
  eq(db.tables.coupons.filter((r) => /^ZASHM_GAME:(available|assigned):/.test(r.description)).length, 1,
    'all other old game codes are gone');
  eq(clear.json.stats.available, 0, 'pool is empty after clearing');

  const emptyClear = await call({ action: 'clear' });
  eq(emptyClear.statusCode, 200, 'clearing an empty pool is safe');
  eq(emptyClear.json.deleted, 0, 'empty clear deletes nothing');
}

console.log('\n[7] admin dispatcher and frontend contracts');
{
  const dispatchReq = new EventEmitter();
  dispatchReq.method = 'OPTIONS';
  dispatchReq.query = { __zshm_route: 'game' };
  dispatchReq.headers = {};
  const dispatchRes = new Res();
  await adminCoupons(dispatchReq, dispatchRes);
  eq(dispatchRes.statusCode, 204, '/api/admin/coupons dispatches __zshm_route=game');

  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const adminSrc = read('src/pages/AdminApp.js');
  ok(/id:'game', label:'Game Discounts'/.test(adminSrc), 'sidebar has a Game Discounts section');
  ok(/function GameDiscountsPanel/.test(adminSrc) && /adminPage === 'game'/.test(adminSrc), 'GameDiscountsPanel is rendered for the game page');
  ok(/generateGameCoupons|refreshGameCoupons/.test(adminSrc), 'panel calls the game coupon pool actions');
  ok(/count > 500/.test(adminSrc) && /max="500"/.test(adminSrc) && /count: '100'/.test(adminSrc), 'panel allows up to 500-code batches');
  ok(/Discount type/.test(adminSrc) && /Fixed amount \(EGP\)/.test(adminSrc) && /Percentage \(%\)/.test(adminSrc),
    'panel lets the owner choose percentage or fixed EGP discount');
  ok(/Min order \(EGP, optional\)/.test(adminSrc) && /Max discount \(EGP, optional\)/.test(adminSrc),
    'panel keeps min order and max discount fields');
  ok(/Pause game/.test(adminSrc) && /Run game/.test(adminSrc), 'panel has a single pause/run game control');
  ok(/Delete all old codes/.test(adminSrc) && /clearGameCoupons/.test(adminSrc), 'panel can delete all old game codes');
  ok(!/Marketing playbook/.test(adminSrc), 'marketing playbook was removed');
  ok(!/Selected products only/.test(adminSrc) && !/Selected categories only/.test(adminSrc) && !/Save targeting/.test(adminSrc),
    'product/category targeting controls were removed');
  ok(!/Batch mode/.test(adminSrc) && !/Replace batch/.test(adminSrc), 'batch mode selector was removed');
  ok(!/Game discount start date/.test(adminSrc) && !/Game discount end date/.test(adminSrc), 'date pickers were removed from the game panel');
  ok(/isFixed && value > 10000000/.test(adminSrc), 'panel caps fixed discounts server-side before submit');
  ok(/24 hours/.test(adminSrc) && /return to the pool/.test(adminSrc), 'panel explains that unused rewards return to the pool after 24 hours');
  ok(/single-use/i.test(adminSrc), 'panel explains that each code is single-use');
  ok(/Low stock:/.test(adminSrc) && /No unused game codes are ready/.test(adminSrc) && /role="alert"/.test(adminSrc),
    'panel shows an alert banner when codes are low or exhausted');
  ok(!/1,000,000 redemptions/.test(adminSrc), 'panel no longer describes shared unlimited codes');
  ok(/used >= 1 \|\|/.test(adminSrc), 'panel marks any used game row as used up even when a legacy row has a huge limit');
  const authSrc = read('src/lib/auth.js');
  ok(/game: 'discounts\.read'/.test(authSrc), 'game page uses the existing discounts.read permission');
  const storeSrc = read('src/store.js');
  ok(/'\/admin\/game-coupons'/.test(storeSrc), 'store calls /admin/game-coupons');
  const workerSrc = read('src/lib/worker-runtime.mjs');
  ok(/\['\/api\/admin\/game-coupons', \{ handler: adminGameCouponsHandler \}\]/.test(workerSrc), 'Worker routes /api/admin/game-coupons');
  ok(/api\/admin\/_game-coupons\.js/.test(workerSrc), 'Worker bundles the admin game coupon handler');
  const vercel = JSON.parse(read('vercel.json'));
  ok((vercel.rewrites || []).some((r) => r.source === '/api/admin/game-coupons'), 'Vercel rewrites /api/admin/game-coupons');
}

console.log('\n[8] simplified game pause config');
{
  eq(handler._test.validateConfigInput({}), { config: { enabled: true } },
    'config defaults to live');
  eq(handler._test.validateConfigInput({ enabled: false }), { config: { enabled: false } },
    'pause flag is preserved');
  eq(handler._test.validateConfigInput({ enabled: true, scope: 'products', productIds: [5], categories: ['Dresses'] }),
    { config: { enabled: true } }, 'legacy targeting inputs are ignored');

  eq((await call({ action: 'config', config: { enabled: false } }, { perms: 'discounts.read' })).statusCode, 403,
    'saving game config requires discounts.write');

  const paused = await call({ action: 'config', config: { enabled: false, scope: 'products', productIds: [5] } });
  eq(paused.statusCode, 200, 'pause config saves');
  eq(paused.json.config, { enabled: false }, 'pause response reflects only the enabled flag');
  const configRows = () => db.tables.coupons.filter((r) => r.code === 'ZASHMGAMECONFIG');
  eq(configRows().length, 1, 'config is stored as one internal coupon row');
  eq(configRows()[0].active, false, 'internal config row is never an active coupon');
  ok(configRows()[0].description.startsWith('ZASHM_GAME:config:v1'), 'config is tagged in the description');
  ok(!/scope|productIds|categories/.test(configRows()[0].description), 'stored config drops old targeting fields');

  const listed = await call({}, { method: 'GET' });
  eq(listed.json.config.enabled, false, 'GET returns the stored config');

  const resumed = await call({ action: 'config', config: { enabled: true } });
  eq(resumed.statusCode, 200, 'resume config saves');
  eq(resumed.json.config, { enabled: true }, 'resume config returns to live');
  eq(configRows().length, 1, 'updating config reuses the same row');

  db.tables.coupons.push({ id: 998, code: 'SAVE10', type: 'percentage', value: 10, discountValue: 10, active: true, startDate: '2020-01-01', endDate: '2099-12-31', usageLimit: 1, usageCount: 0, description: 'Summer promo' });
  const adminReq = new EventEmitter();
  adminReq.method = 'GET';
  adminReq.query = {};
  adminReq.headers = { 'x-test-perms': 'discounts.read' };
  const adminRes = new Res();
  await adminCoupons(adminReq, adminRes);
  eq(adminRes.statusCode, 200, '/api/admin/coupons lists normal coupons');
  ok(adminRes.json.discounts.some((d) => d.code === 'SAVE10'), 'normal SAVE10 coupon stays visible');
  ok(!adminRes.json.discounts.some((d) => d.code === 'ZASHMGAMECONFIG'), 'internal config row is hidden from the discounts list');
  ok(!adminRes.json.discounts.some((d) => String(d.description || '').startsWith('ZASHM_GAME:')), 'game pool codes are hidden from the discounts list');

  const adminSrc = readFileSync(join(ROOT, 'src/pages/AdminApp.js'), 'utf8');
  ok(/saveGameCouponConfig/.test(adminSrc), 'admin panel calls the config save action');
  const storeSrc = readFileSync(join(ROOT, 'src/store.js'), 'utf8');
  ok(/saveGameCouponConfig/.test(storeSrc) && /action: 'config'/.test(storeSrc), 'store exposes saveGameCouponConfig');
  ok(/clearGameCoupons/.test(storeSrc) && /action: 'clear'/.test(storeSrc), 'store exposes clearGameCoupons');
  ok(/gameCouponsConfig/.test(storeSrc), 'store holds the game config state');
}

console.log(`\ngame-coupons: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
