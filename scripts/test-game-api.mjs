/**
 * Behaviour tests for api/_game.js (server-authoritative unique reward claims).
 *
 * The shared _lib is stubbed in require.cache and backed by an in-memory
 * PostgREST-style coupons table so claims and compare-and-swap races are real.
 *
 *   node scripts/test-game-api.mjs
 */
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire as createEsmRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esmRequire = createEsmRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createFakeDb } = esmRequire('./lib/fake-game-db.cjs');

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
const counters = new Map();
let limiterDegraded = false;
const libPath = require.resolve('../api/_lib.js');

function gameRow(code, overrides = {}) {
  return {
    id: 1000 + db.tables.coupons.length + 1,
    code,
    type: 'percentage',
    value: 10,
    discountValue: 10,
    active: true,
    description: 'ZASHM_GAME:available:aaaaaaaaaaaa',
    startDate: '2020-01-01',
    endDate: '2099-12-31',
    usageLimit: 1000000,
    usageCount: 0,
    minOrderAmount: 0,
    maxDiscount: null,
    ...overrides,
  };
}

function seedPool(count, prefix = 'PLAY') {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  db.tables.coupons = Array.from({ length: count }, (_, i) => {
    let n = i;
    let suffix = '';
    for (let k = 0; k < 8; k += 1) {
      suffix = alphabet[n % alphabet.length] + suffix;
      n = Math.floor(n / alphabet.length);
    }
    return gameRow(`${prefix}${suffix}`);
  });
}

const fakeLib = {
  env: (name) => (name === 'SESSION_SECRET' ? 'test-secret-for-game-reward' : ''),
  json: (res, status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  },
  applyCors: () => {},
  handleOptions: (req, res) => { res.statusCode = 204; res.end(); },
  enforceMutationOrigin: () => true,
  clientIp: (req) => (req.headers && req.headers['x-fake-ip']) || '127.0.0.1',
  parseCookies: (req) => {
    const out = {};
    const raw = req.headers && req.headers.cookie;
    if (typeof raw !== 'string') return out;
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  },
  appendSetCookie: (res, value) => {
    const prev = res.headers['set-cookie'];
    if (!prev) res.setHeader('Set-Cookie', value);
    else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, value]);
    else res.setHeader('Set-Cookie', [prev, value]);
  },
  rateLimitShared: async (key, max, windowMs, options) => {
    if (options && options.strict && limiterDegraded) {
      return { allowed: false, degraded: true, remaining: 0, resetIn: 60 };
    }
    const now = Date.now();
    const cur = counters.get(key);
    const entry = cur && cur.resetAt > now ? cur : { count: 0, resetAt: now + windowMs };
    entry.count += 1;
    counters.set(key, entry);
    return {
      allowed: entry.count <= max,
      degraded: false,
      remaining: Math.max(0, max - entry.count),
      resetIn: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  },
  rateLimitSharedStrict: async (key, max, windowMs) =>
    fakeLib.rateLimitShared(key, max, windowMs, { strict: true }),
  rateLimitPeekShared: async (key) => {
    const cur = counters.get(key);
    const now = Date.now();
    if (!cur || cur.resetAt <= now) return { count: 0, resetIn: 0 };
    return { count: cur.count, resetIn: Math.ceil((cur.resetAt - now) / 1000) };
  },
  tooMany: (res, resetIn) => {
    res.statusCode = 429;
    res.setHeader('Retry-After', String(resetIn));
    res.end(JSON.stringify({ error: 'Too many requests' }));
  },
  supabaseAdmin: () => db,
  cairoDateString: () => '2026-12-25',
  couponIsRedeemable: (row, today) => {
    if (!row || row.active !== true) return false;
    if (!(row.startDate <= today && row.endDate >= today)) return false;
    if (!(Number(row.usageCount || 0) < Number(row.usageLimit || 0))) return false;
    return Number(row.value || row.discountValue) > 0;
  },
  readBody: (req, maxBytes) => new Promise((resolve, reject) => {
    const contentType = String((req.headers && req.headers['content-type']) || '').toLowerCase();
    if (contentType && !contentType.startsWith('application/json')) {
      reject(Object.assign(new Error('Content-Type'), { status: 415 }));
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > maxBytes) reject(Object.assign(new Error('Too large'), { status: 413 })); else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
  }),
};

require.cache[libPath] = {
  id: libPath, filename: libPath, loaded: true, children: [], paths: [], exports: fakeLib,
};

const handler = require('../api/_game.js');
const T = handler._test;

class Res {
  constructor() { this.statusCode = 200; this.headers = {}; this.body = ''; this.ended = false; }
  setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; }
  end(body) { this.body = body === undefined ? '' : String(body); this.ended = true; }
  get json() { try { return JSON.parse(this.body); } catch { return {}; } }
}

async function call(body, { cookie = '', method = 'POST', headers = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = { 'content-type': 'application/json', origin: 'https://zashm.za-shm.workers.dev', ...headers };
  if (cookie) req.headers.cookie = cookie;
  const res = new Res();
  const p = handler(req, res);
  if (method === 'POST') {
    setImmediate(() => {
      req.emit('data', Buffer.from(JSON.stringify(body)));
      req.emit('end');
    });
  }
  await p;
  return res;
}

function extractCookie(res, name = 'zashm_game_vid') {
  const raw = res.headers['set-cookie'];
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : [raw];
  const found = list.find((v) => new RegExp(`${name}=`).test(v)) || '';
  const m = new RegExp(`${name}=([^;]+)`).exec(found);
  return m ? `${name}=${m[1]}` : '';
}

function agedPlayToken(visitorId, ageMs) {
  const crypto = require('node:crypto');
  const issuedAt = Date.now() - ageMs;
  const payload = `p1.${issuedAt}.${crypto.randomBytes(16).toString('hex')}`;
  const sig = crypto.createHmac('sha256', 'test-secret-for-game-reward')
    .update(`game:${payload}:${visitorId}`).digest('hex');
  return `${payload}.${sig}`;
}

console.log('\n[1] signed visitor and play tokens');
{
  const visitorId = 'a'.repeat(32);
  const cookie = T.encodeVisitor(visitorId);
  eq(T.decodeVisitor(cookie), visitorId, 'valid visitor cookie decodes');
  eq(T.decodeVisitor(cookie.replace(/.$/, cookie.endsWith('a') ? 'b' : 'a')), null, 'tampered visitor cookie rejected');
  eq(T.decodeVisitor(T.encodeVisitor(visitorId).replace(/^v1\.\d+/, 'v1.1')), null, 'expired visitor cookie rejected');

  const token = agedPlayToken(visitorId, 6000);
  ok(T.verifyPlayToken(token, visitorId, Date.now()), '6s-old play token accepted');
  ok(!T.verifyPlayToken(token, visitorId, Date.now() - 4000), '2s-old play token rejected (too fast)');
  ok(!T.verifyPlayToken(token, 'b'.repeat(32), Date.now()), 'play token bound to its visitor cookie');
  ok(!T.verifyPlayToken(token, visitorId, Date.now() + 11 * 60 * 1000), 'expired play token rejected');
}

console.log('\n[2] start action and pool availability');
{
  counters.clear();
  seedPool(10);
  const r = await call({ action: 'start' });
  eq(r.statusCode, 200, 'start returns 200');
  ok(typeof r.json.token === 'string' && r.json.token.startsWith('p1.'), 'start returns a signed play token');
  eq(r.json.rewardAvailable, true, 'start reports reward available when an available pool exists');
  const cookie = extractCookie(r);
  ok(/zashm_game_vid=v1\./.test(cookie), 'start sets visitor cookie');
  const setCookie = (Array.isArray(r.headers['set-cookie']) ? r.headers['set-cookie'] : [r.headers['set-cookie']]).join(',');
  ok(/HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Strict/.test(setCookie), 'visitor cookie is HttpOnly + Secure + SameSite=Strict');

  const visitorId = T.decodeVisitor(cookie.slice('zashm_game_vid='.length));
  eq(extractCookie(await call({ action: 'start' }, { cookie })), '', 'reuses existing valid visitor cookie');
  ok(T.verifyPlayToken(r.json.token, visitorId, Date.now() + 5000), 'issued token is bound to that visitor');

  db.tables.coupons = [];
  eq((await call({ action: 'start' })).json.rewardAvailable, false, 'empty pool -> rewardAvailable false');
  seedPool(1, 'PLAYOLD');
  db.tables.coupons[0].endDate = '2020-01-01';
  eq((await call({ action: 'start' })).json.rewardAvailable, false, 'expired pool -> rewardAvailable false');
  db.tables.coupons[0].endDate = '2099-12-31';
  db.tables.coupons[0].active = false;
  eq((await call({ action: 'start' })).json.rewardAvailable, false, 'paused pool -> rewardAvailable false');
  seedPool(2);
}

console.log('\n[3] reward guards and invalid-request IP budget');
{
  counters.clear();
  seedPool(4);
  const visitorId = 'c'.repeat(32);
  const cookie = `zashm_game_vid=${T.encodeVisitor(visitorId)}`;
  const token = agedPlayToken(visitorId, 6000);

  eq((await call({ action: 'reward', token })).statusCode, 403, 'no visitor cookie -> 403');
  eq((await call({ action: 'reward', token: agedPlayToken(visitorId, 1000) }, { cookie })).statusCode, 400, 'too-fast play -> 400');
  eq((await call({ action: 'reward', token: agedPlayToken('d'.repeat(32), 6000) }, { cookie })).statusCode, 400, 'token for another visitor -> 400');
  eq((await call({ action: 'reward', token: 'garbage' }, { cookie })).statusCode, 400, 'malformed token -> 400');
  eq((await call({ action: 'bogus' }, { cookie })).statusCode, 400, 'unknown action -> 400');
  eq((await call({ action: 'start' }, { method: 'GET' })).statusCode, 405, 'GET -> 405');
  eq(counters.has(`game:reward:ip:127.0.0.1`), false, 'invalid cookie/token requests do not burn the per-IP reward budget');

  db.tables.coupons = [];
  eq((await call({ action: 'reward', token }, { cookie })).statusCode, 409, 'empty pool -> 409');
  eq(counters.has(`game:reward:token:${require('node:crypto').createHash('sha256').update(token).digest('hex')}`), false,
    'empty pool does not burn the single-use token');
  seedPool(4);
}

console.log('\n[4] shared reward issuance and one-active-reward-per-visitor lock');
{
  counters.clear();
  seedPool(10);
  const visitorId = 'e'.repeat(32);
  const cookie = `zashm_game_vid=${T.encodeVisitor(visitorId)}`;
  const token = agedPlayToken(visitorId, 6000);

  const first = await call({ action: 'reward', token }, { cookie });
  eq(first.statusCode, 200, 'valid win returns 200');
  eq(typeof first.json.code, 'string', 'returns one code');
  eq(first.json.percentage, 10, 'returns the coupon discount percentage for the gift reveal');
  ok(/^PLAY[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(first.json.code), 'code matches the game coupon format');
  const claimedRow = db.tables.coupons.find((r) => r.code === first.json.code);
  ok(/^ZASHM_GAME:available:[a-f0-9]{12}$/.test(claimedRow.description), 'shared code stays in the available pool');
  eq(claimedRow.usageLimit, 1000000, 'shared code allows effectively unlimited redemptions');
  eq(claimedRow.usageCount, 0, 'issuing a reward does not consume a use');

  const rewardCookie = extractCookie(first, T.REWARD_COOKIE);
  ok(/^zashm_game_code=c1\./.test(rewardCookie), 'reward claim sets a signed reward cookie');
  eq(T.decodeRewardCode(rewardCookie.slice(`${T.REWARD_COOKIE}=`.length), visitorId).code, first.json.code,
    'reward cookie is bound to this visitor and code');
  eq(T.decodeRewardCode(rewardCookie.slice(`${T.REWARD_COOKIE}=`.length), 'f'.repeat(32)), null,
    'reward cookie cannot be used by another visitor');

  const replay = await call({ action: 'reward', token }, { cookie: `${cookie}; ${rewardCookie}` });
  eq(replay.statusCode, 200, 'same play token after claim returns the existing active reward');
  eq(replay.json.code, first.json.code, 'replay returns the same active code');
  eq(replay.json.alreadyClaimed, true, 'replay is marked alreadyClaimed');

  const second = await call({ action: 'reward', token: agedPlayToken(visitorId, 6000) }, { cookie: `${cookie}; ${rewardCookie}` });
  eq(second.statusCode, 200, 'new win while code is unused returns existing reward (no farming)');
  eq(second.json.code, first.json.code, 'does not issue a second active code');
  eq(second.json.alreadyClaimed, true, 'second attempt is marked alreadyClaimed');

  const startLocked = await call({ action: 'start' }, { cookie: `${cookie}; ${rewardCookie}` });
  eq(startLocked.statusCode, 200, 'start still responds 200 while reward is locked');
  eq(startLocked.json.rewardLocked, true, 'start reports rewardLocked when an unused won code exists');
  eq(startLocked.json.activeReward.code, first.json.code, 'start returns the existing active reward code');
  ok(!startLocked.json.token, 'no play token is issued while reward is locked');

  // Once the code reaches its usage limit, the visitor may play and win again.
  claimedRow.usageCount = claimedRow.usageLimit;
  const startAfterUse = await call({ action: 'start' }, { cookie });
  eq(startAfterUse.json.rewardLocked, false, 'after the code is used up, visitor is no longer locked');
  ok(typeof startAfterUse.json.token === 'string' && startAfterUse.json.token.startsWith('p1.'), 'after use, a new play token is issued');
  const third = await call({ action: 'reward', token: agedPlayToken(visitorId, 6000) }, { cookie });
  eq(third.statusCode, 200, 'after use, visitor can win a new reward');
  ok(third.json.code !== first.json.code, 'new reward after use is a different code');
}

console.log('\n[5] concurrent winners share the pool and spread across least-used codes');
{
  counters.clear();
  seedPool(10);
  const results = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const visitorId = (i + 10).toString(16).padStart(2, '0').repeat(16);
    const cookie = `zashm_game_vid=${T.encodeVisitor(visitorId)}`;
    const token = agedPlayToken(visitorId, 6000);
    return call({ action: 'reward', token }, { cookie, headers: { 'x-fake-ip': `198.51.100.${i + 1}` } });
  }));
  ok(results.every((r) => r.statusCode === 200), '10 concurrent winners all succeeded');
  ok(results.every((r) => db.tables.coupons.some((c) => c.code === r.json.code)), 'all issued codes come from the shared pool');
  eq(db.tables.coupons.filter((r) => /^ZASHM_GAME:assigned:/.test(r.description)).length, 0, 'no coupon row is rewritten on claim');
  ok(db.tables.coupons.every((r) => r.usageCount === 0), 'claim never increments usageCount (checkout does that atomically)');

  // A single shared code can be handed to multiple distinct shoppers.
  seedPool(1);
  const sharedCode = db.tables.coupons[0].code;
  const a = await call({ action: 'reward', token: agedPlayToken('1'.repeat(32), 6000) },
    { cookie: `zashm_game_vid=${T.encodeVisitor('1'.repeat(32))}`, headers: { 'x-fake-ip': '198.51.100.21' } });
  const b = await call({ action: 'reward', token: agedPlayToken('2'.repeat(32), 6000) },
    { cookie: `zashm_game_vid=${T.encodeVisitor('2'.repeat(32))}`, headers: { 'x-fake-ip': '198.51.100.22' } });
  eq(a.json.code, sharedCode, 'first shopper receives the shared code');
  eq(b.json.code, sharedCode, 'second shopper can receive the same shared code');

  // Distribution prefers the least-used codes and skips exhausted ones.
  seedPool(5);
  db.tables.coupons[0].usageCount = 1000000;
  for (let i = 1; i < 4; i += 1) db.tables.coupons[i].usageCount = 12;
  const leastUsed = db.tables.coupons[4].code;
  const picks = new Set();
  for (let i = 0; i < 12; i += 1) {
    const vid = (i + 40).toString(16).padStart(2, '0').repeat(16);
    const res = await call({ action: 'reward', token: agedPlayToken(vid, 6000) },
      { cookie: `zashm_game_vid=${T.encodeVisitor(vid)}`, headers: { 'x-fake-ip': `198.51.100.${40 + i}` } });
    picks.add(res.json.code);
  }
  eq([...picks], [leastUsed], 'winners are routed to the least-used code first');
  db.tables.coupons[4].usageCount = 1000000;
  const afterExhaust = new Set();
  for (let i = 0; i < 12; i += 1) {
    const vid = (i + 60).toString(16).padStart(2, '0').repeat(16);
    const res = await call({ action: 'reward', token: agedPlayToken(vid, 6000) },
      { cookie: `zashm_game_vid=${T.encodeVisitor(vid)}`, headers: { 'x-fake-ip': `198.51.100.${60 + i}` } });
    afterExhaust.add(res.json.code);
  }
  ok([...afterExhaust].every((code) => code !== leastUsed && code !== db.tables.coupons[0].code),
    'exhausted codes are never issued again');
  ok(afterExhaust.size > 1, 'once the least-used tier is spent, winners spread across the next tier');
}

console.log('\n[6] degraded shared limiter fails closed for reward issuance');
{
  counters.clear();
  seedPool(4);
  limiterDegraded = true;
  const visitorId = '9'.repeat(32);
  const cookie = `zashm_game_vid=${T.encodeVisitor(visitorId)}`;
  const token = agedPlayToken(visitorId, 6000);
  const res = await call({ action: 'reward', token }, { cookie });
  ok(res.statusCode === 429 || res.statusCode === 409, 'degraded limiter rejects reward claim');
  ok(!res.json.code, 'degraded limiter never discloses a code');
  eq((await call({ action: 'start' })).statusCode, 200, 'game remains playable when shared limiter is degraded');
  limiterDegraded = false;
}

console.log('\n[7] client, routing and bundle contracts');
{
  const gameSrc = readFileSync(join(ROOT, 'src/components/shop/MemoryDiscountGame.js'), 'utf8');
  const artSrc = readFileSync(join(ROOT, 'src/components/shop/GameCardArt.js'), 'utf8');
  ok(!/VITE_GAME_REWARD_CODE|sessionStorage|GAME_REWARD_CODE/.test(gameSrc), 'game component has no embedded reward code or client cap');
  ok(/GAME_ART/.test(gameSrc) && /GameCardBack/.test(gameSrc), 'game uses the custom luxury card artwork');
  ok(/linearGradient/.test(artSrc) && /Crown/.test(artSrc) && /Handbag/.test(artSrc), 'artwork defines bespoke gold luxury illustrations');
  ok(/action: 'start'/.test(gameSrc) && /action: 'reward'/.test(gameSrc), 'game calls the server for start + reward');
  ok(/if \(autoStart\) startTimer\(\)/.test(gameSrc) && /COUNTDOWN_SECONDS = 3/.test(gameSrc),
    'Play again runs a 3-2-1 countdown then restarts the 30-second timer');
  ok(/focusFirstElement/.test(gameSrc) && /trapTabKey/.test(gameSrc) && /redirectOutsideFocus/.test(gameSrc),
    'uses the shared modal focus trap');
  ok(/Retry reward/.test(gameSrc), 'claim error offers a retry');
  const productSrc = readFileSync(join(ROOT, 'src/pages/ProductPage.js'), 'utf8');
  ok(/<MemoryDiscountGame productId=\{p\.id\} category=\{p\.category\} \/>/.test(productSrc) && productSrc.indexOf('<SizeFinder') < productSrc.indexOf('<MemoryDiscountGame'),
    'drawer is mounted right under SizeFinder with product targeting');
  const homeSrc = readFileSync(join(ROOT, 'src/pages/HomePage.js'), 'utf8');
  ok(!/MemoryDiscountGame/.test(homeSrc), 'game removed from the home page');
  const runtimeSrc = readFileSync(join(ROOT, 'src/lib/worker-runtime.mjs'), 'utf8');
  ok(/\['\/api\/game'/.test(runtimeSrc), 'Worker routes /api/game');
  ok(!/GAME_REWARD_CODE/.test(runtimeSrc), 'no static reward code env in the Worker');
  const apiSrc = readFileSync(join(ROOT, 'api/_game.js'), 'utf8');
  ok(/rateLimitSharedStrict/.test(apiSrc) && /enforceMutationOrigin/.test(apiSrc), 'reward issuance fails closed and enforces Origin');
  ok(/pickFromPool/.test(apiSrc) && /\.order\('usageCount', \{ ascending: true \}\)/.test(apiSrc), 'claim spreads winners across the least-used shared codes');
  ok(/encodeRewardCode/.test(apiSrc) && /decodeRewardCode/.test(apiSrc), 'active reward is tracked with a signed visitor-bound cookie');
  const poolSrc = readFileSync(join(ROOT, 'api/_game-pool.js'), 'utf8');
  ok(/ZASHM_GAME:available:/.test(poolSrc) && /ZASHM_GAME:assigned:/.test(poolSrc), 'pool contract is shared between game and admin');
  const realLibSrc = readFileSync(join(ROOT, 'api/_lib.js'), 'utf8');
  ok(/  appendSetCookie,\n/.test(realLibSrc.split('module.exports = {')[1] || ''),
    'api/_lib.js exports appendSetCookie used by the visitor cookie');
  const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
  const rewrite = (source) => (vercel.rewrites || []).find((r) => r.source === source);
  eq(rewrite('/api/admin/game-coupons')?.destination, '/api/admin/coupons?__zshm_route=game',
    'Vercel mounts the admin game pool on the existing coupons function');

  const buildDir = join(ROOT, 'build');
  if (existsSync(buildDir)) {
    const assets = join(buildDir, 'assets');
    if (existsSync(assets)) {
      const files = readdirSync(assets).filter((f) => f.endsWith('.js'));
      const leaked = files.filter((f) => /GAME_REWARD_CODE|PLAY[A-Z2-9]{8}/.test(readFileSync(join(assets, f), 'utf8')));
      eq(leaked, [], 'local build contains no static reward code or generated coupon codes');
    }
  } else {
    console.log('  note build/ not present — bundle leak check skipped (run npm run build)');
  }
}

console.log('\n[8] assigned rows ahead of available rows in the coupon table');
{
  counters.clear();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const makeCode = (i) => {
    let n = i;
    let suffix = '';
    for (let k = 0; k < 8; k += 1) {
      suffix = alphabet[n % alphabet.length] + suffix;
      n = Math.floor(n / alphabet.length);
    }
    return `PLAY${suffix}`;
  };
  // Reproduce the production layout: 25 already-assigned, unused, active
  // coupons precede the available batch in id order.
  db.tables.coupons = Array.from({ length: 25 }, (_, i) =>
    gameRow(makeCode(100 + i), { description: 'ZASHM_GAME:assigned:bbbbbbbbbbbb' }));
  const readyCodes = ['READYAAAA', 'READYBBBB', 'READYCCCC'].map((c) => c.replace(/[^A-Z2-9]/g, 'A'));
  for (let i = 0; i < readyCodes.length; i += 1) {
    db.tables.coupons.push(gameRow(readyCodes[i], { description: 'ZASHM_GAME:available:cccccccccccc' }));
  }

  const start = await call({ action: 'start' });
  eq(start.statusCode, 200, 'start returns 200 with assigned rows at the top of the pool');
  eq(start.json.rewardAvailable, true, 'start reports reward available even when the first 5 rows are assigned');

  const visitorId = 'f'.repeat(32);
  const cookie = `zashm_game_vid=${T.encodeVisitor(visitorId)}`;
  const reward = await call({ action: 'reward', token: agedPlayToken(visitorId, 6000) }, { cookie });
  eq(reward.statusCode, 200, 'reward claim succeeds with assigned rows at the top of the pool');
  ok(readyCodes.includes(reward.json.code), 'claimed code comes from the available batch');

  // One-active-reward lookup must not be crowded out by other visitors'
  // assigned codes either.
  const vh = require('node:crypto').createHash('sha256').update(`game-visitor:${visitorId}`).digest('hex').slice(0, 12);
  db.tables.coupons[22].description = `ZASHM_GAME:assigned:bbbbbbbbbbbb:${vh}`;
  const locked = await call({ action: 'start' }, { cookie });
  eq(locked.json.rewardLocked, true, 'active reward lock finds this visitor past 20 other assigned rows');
  eq(locked.json.activeReward.code, db.tables.coupons[22].code, 'active reward lock returns the visitor\'s own code');
}

console.log('\n[9] admin global pause and product targeting');
{
  const pool = require('../api/_game-pool.js');
  counters.clear();
  seedPool(3);
  const setCfg = (cfg) => {
    const desc = pool.serializeGameConfig(cfg);
    const row = db.tables.coupons.find((r) => r.code === 'ZASHMGAMECONFIG');
    if (row) row.description = desc;
    else db.tables.coupons.push({ id: 999999, code: 'ZASHMGAMECONFIG', description: desc, active: false });
  };
  const vis = 'a'.repeat(32);
  const cookie = `zashm_game_vid=${T.encodeVisitor(vis)}`;

  const statusLive = await call({ action: 'status', productId: 7, category: 'Dresses' });
  eq(statusLive.json.enabled, true, 'default config keeps the game live');
  eq(statusLive.json.applicable, true, 'default config applies to every product');
  eq(statusLive.json.rewardAvailable, true, 'default config reports a reward');

  setCfg({ enabled: false, scope: 'all' });
  const pausedStatus = await call({ action: 'status', productId: 7, category: 'Dresses' });
  eq(pausedStatus.json.enabled, false, 'status reports the game paused');
  eq(pausedStatus.json.rewardAvailable, false, 'paused game offers no reward');
  const pausedStart = await call({ action: 'start', productId: 7, category: 'Dresses' });
  eq(pausedStart.json.enabled, false, 'start reports the game disabled');
  eq(pausedStart.json.token, '', 'paused game issues no play token');
  const pausedReward = await call({ action: 'reward', token: agedPlayToken(vis, 6000) }, { cookie });
  eq(pausedReward.statusCode, 409, 'paused game refuses reward claims');

  setCfg({ enabled: true, scope: 'products', productIds: [7] });
  const otherStart = await call({ action: 'start', productId: 8, category: 'Dresses' });
  eq(otherStart.json.applicable, false, 'product outside targeting is not applicable');
  eq(otherStart.json.token, '', 'non-targeted product gets no play token');
  eq((await call({ action: 'status', productId: 8, category: 'Dresses' })).json.rewardAvailable, false,
    'non-targeted product reports no reward');
  const targetStart = await call({ action: 'start', productId: 7, category: 'Anything' });
  eq(targetStart.json.applicable, true, 'targeted product is applicable');
  ok(typeof targetStart.json.token === 'string' && targetStart.json.token.length > 0, 'targeted product gets a token');

  setCfg({ enabled: true, scope: 'categories', categories: ['Dresses'] });
  eq((await call({ action: 'status', productId: 8, category: 'Shoes' })).json.applicable, false,
    'category outside targeting is not applicable');
  eq((await call({ action: 'status', productId: 8, category: 'Dresses' })).json.applicable, true,
    'targeted category is applicable');

  const gameSrc = readFileSync(join(ROOT, 'src/components/shop/MemoryDiscountGame.js'), 'utf8');
  ok(/action: 'status'/.test(gameSrc) && /gameVisible/.test(gameSrc), 'storefront checks status and hides when paused or out of scope');
  ok(/productId, category/.test(gameSrc), 'storefront sends its product context to /api/game');
  setCfg({ enabled: true, scope: 'all' });
}

console.log(`\ngame-api: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
