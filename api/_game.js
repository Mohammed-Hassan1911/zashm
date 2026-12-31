'use strict';

/**
 * POST /api/game — server-authoritative reward issuance for the Match & Unlock
 * floating reward game.
 *
 * The discount codes are NEVER embedded in the browser bundle. The owner
 * generates a pool of unique single-use percentage or fixed-amount coupons in the admin
 * "Game Discounts" section. After a signed play token passes the win checks,
 * this route atomically assigns one available code from the newest batch to
 * that visitor and reveals only that code. A won code stays reserved for that
 * visitor (shown on every open) for 24 hours or until used; unused holds return
 * to the pool so another player can win them. Each code is valid for one redemption;
 * api/orders.js and atomic_place_order() remain the final authority at checkout.
 *
 * Actions:
 *   { action: 'status' }        -> { enabled, applicable, scope, rewardAvailable,
 *                                    rewardLocked, activeReward? }
 *   { action: 'start' }         -> { token, rewardAvailable, ... }
 *   { action: 'reward', token } -> { code, type, value, percentage }
 */

const crypto = require('crypto');
const {
  json,
  applyCors,
  handleOptions,
  enforceMutationOrigin,
  readBody,
  clientIp,
  rateLimitShared,
  rateLimitSharedStrict,
  rateLimitPeekShared,
  tooMany,
  supabaseAdmin,
  parseCookies,
  appendSetCookie,
  env,
  cairoDateString,
  couponIsRedeemable,
} = require('./_lib');
const {
  POOL_AVAILABLE,
  POOL_ASSIGNED,
  GAME_COUPON_COLUMNS,
  GAME_CODE_USE_LIMIT,
  GAME_CONFIG_CODE,
  DEFAULT_GAME_CONFIG,
  parsePoolDescription,
  assignedHoldExpired,
  releaseExpiredRewards,
  parseGameConfigRow,
  isGameConfigRow,
  assignedDescription,
} = require('./_game-pool');

const VISITOR_COOKIE = 'zashm_game_vid';
const REWARD_COOKIE = 'zashm_game_code';
const VISITOR_TTL_SEC = 180 * 24 * 60 * 60; // 180 days
const VISITOR_TTL_MS = VISITOR_TTL_SEC * 1000;
const PLAY_TOKEN_TTL_MS = 10 * 60 * 1000;
const MIN_PLAY_MS = 5 * 1000;
const MAX_REWARDS_PER_VISITOR = 3;
const REWARD_WINDOW_MS = 24 * 60 * 60 * 1000;
const PER_IP_REWARDS = 12;
const PER_IP_WINDOW_MS = 15 * 60 * 1000;
const ROUTE_MAX = 30;
const ROUTE_WINDOW_MS = 10 * 60 * 1000;

const VISITOR_RE = /^v1\.(\d{1,16})\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const PLAY_RE = /^p1\.(\d{1,16})\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const CODE_RE = /^c1\.(\d{1,16})\.([A-Z0-9]{12})\.([a-f0-9]{64})$/;

function signGameValue(value) {
  const secret = env('SESSION_SECRET');
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update(`game:${value}`).digest('hex');
}

function signatureValid(value, sig) {
  const expected = signGameValue(value);
  if (!expected || typeof sig !== 'string' || sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'));
}

function encodeVisitor(id) {
  const payload = `v1.${Date.now() + VISITOR_TTL_MS}.${id}`;
  return `${payload}.${signGameValue(payload)}`;
}

function decodeVisitor(token) {
  if (typeof token !== 'string') return null;
  const m = VISITOR_RE.exec(token);
  if (!m) return null;
  const exp = Number(m[1]);
  if (!Number.isSafeInteger(exp) || exp <= Date.now()) return null;
  if (!signatureValid(`v1.${m[1]}.${m[2]}`, m[3])) return null;
  return m[2];
}

function makePlayToken(visitorId) {
  const payload = `p1.${Date.now()}.${crypto.randomBytes(16).toString('hex')}`;
  return `${payload}.${signGameValue(`${payload}:${visitorId}`)}`;
}

function verifyPlayToken(token, visitorId, now) {
  if (typeof token !== 'string' || token.length > 256) return false;
  const m = PLAY_RE.exec(token);
  if (!m) return false;
  const issuedAt = Number(m[1]);
  if (!Number.isSafeInteger(issuedAt)) return false;
  const age = now - issuedAt;
  if (age < MIN_PLAY_MS || age > PLAY_TOKEN_TTL_MS) return false;
  return signatureValid(`p1.${m[1]}.${m[2]}:${visitorId}`, m[3]);
}

function hashKey(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function visitorHash(visitorId) {
  return crypto.createHash('sha256').update(`game-visitor:${String(visitorId)}`).digest('hex').slice(0, 12);
}

function setVisitorCookie(res, token) {
  appendSetCookie(
    res,
    `${VISITOR_COOKIE}=${encodeURIComponent(token)}; Path=/; Secure; SameSite=Strict; HttpOnly; Max-Age=${VISITOR_TTL_SEC}`
  );
}

// Signed record of the code this visitor won, used to enforce one active
// reward per visitor when codes are shared across many shoppers. The cookie is
// HttpOnly + bound to the visitor id, so a shopper cannot edit or swap it.
function encodeRewardCode(code, visitorId) {
  const payload = `c1.${Date.now() + VISITOR_TTL_MS}.${code}`;
  const sig = crypto.createHmac('sha256', env('SESSION_SECRET'))
    .update(`game-code:${payload}:${visitorId}`).digest('hex');
  return `${payload}.${sig}`;
}

function decodeRewardCode(token, visitorId) {
  if (typeof token !== 'string') return null;
  const m = CODE_RE.exec(token);
  if (!m) return null;
  const exp = Number(m[1]);
  if (!Number.isSafeInteger(exp) || exp <= Date.now()) return null;
  const expected = crypto.createHmac('sha256', env('SESSION_SECRET'))
    .update(`game-code:c1.${m[1]}.${m[2]}:${visitorId}`).digest('hex');
  if (!expected || expected.length !== m[3].length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(m[3], 'utf8'), Buffer.from(expected, 'utf8'))) return null;
  return { code: m[2] };
}

function setRewardCookie(res, token) {
  appendSetCookie(
    res,
    `${REWARD_COOKIE}=${encodeURIComponent(token)}; Path=/; Secure; SameSite=Strict; HttpOnly; Max-Age=${VISITOR_TTL_SEC}`
  );
}

function isAvailablePoolRow(row, today) {
  const parsed = parsePoolDescription(row && row.description);
  return Boolean(parsed && parsed.state === 'available' && couponIsRedeemable(row, today));
}

function isActiveAssignedReward(row, today, vh, now = Date.now()) {
  const parsed = parsePoolDescription(row && row.description);
  if (!parsed || parsed.state !== 'assigned') return false;
  // Only lock the visitor who owns this code, and only while the hold is
  // unexpired. Legacy assigned codes (no hash/timestamp) never hold a reward.
  if (!parsed.visitorHash || parsed.visitorHash !== vh) return false;
  if (assignedHoldExpired(parsed, now)) return false;
  if (Number(row.usageCount || 0) !== 0) return false;
  if (row.active !== true) return false;
  const start = typeof row.startDate === 'string' ? row.startDate : String(row.startDate || '');
  const end = typeof row.endDate === 'string' ? row.endDate : String(row.endDate || '');
  return Boolean(start && end && start <= today && end >= today);
}

function rewardDetails(row) {
  const type = row.type === 'percentage' ? 'percentage' : 'fixed';
  const value = Number(row.value ?? row.discountValue);
  if (!Number.isFinite(value)) return { type, value: null, percentage: null };
  return { type, value, percentage: type === 'percentage' ? value : null };
}

// Legacy single-use batches tagged a code with the winner's visitor hash.
async function findActiveAssignedReward(visitorId) {
  const vh = visitorHash(visitorId);
  try {
    const { data, error } = await supabaseAdmin()
      .from('coupons')
      .select(GAME_COUPON_COLUMNS)
      // Bind the lookup to this visitor's tag suffix: scanning the first N
      // assigned rows would miss their code once other winners fill those rows.
      .like('description', `${POOL_ASSIGNED}%:${vh}`)
      .eq('active', true)
      .eq('usageCount', 0)
      .limit(20);
    if (error) throw error;
    const today = cairoDateString();
    const row = (Array.isArray(data) ? data : []).find((r) => isActiveAssignedReward(r, today, vh));
    if (!row) return null;
    return { code: row.code, ...rewardDetails(row) };
  } catch (err) {
    console.error('Game reward lookup failed:', (err && err.code) || 'unknown');
    return null;
  }
}

// One active, unused game reward per visitor prevents farming more codes by
// replaying the game before using a won code at checkout. Shared codes are
// tracked via a signed HttpOnly cookie bound to the visitor; legacy assigned
// rows are still honoured as a fallback.
async function findActiveReward(visitorId, cookies) {
  // Cheap cookie check first: shared-code visitors avoid the assigned-row query.
  const claimed = decodeRewardCode(cookies[REWARD_COOKIE], visitorId);
  if (claimed) {
    try {
      const { data: row, error } = await supabaseAdmin()
        .from('coupons')
        .select(GAME_COUPON_COLUMNS)
        .eq('code', claimed.code)
        .maybeSingle();
      if (error) throw error;
      const today = cairoDateString();
      const vh = visitorHash(visitorId);
      // The cookie only points at the code string. The row must still be
      // actively assigned to THIS visitor within the hold window: after a
      // recycled code is claimed by someone else (or used), the old visitor is
      // released to play again instead of seeing a stale/foreign reward.
      if (row && parsePoolDescription(row.description) &&
          isActiveAssignedReward(row, today, vh) && couponIsRedeemable(row, today)) {
        return { code: row.code, ...rewardDetails(row) };
      }
    } catch (err) {
      console.error('Game reward lookup failed:', (err && err.code) || 'unknown');
    }
  }
  return findActiveAssignedReward(visitorId);
}

// Release expired holds lazily before any pool read/claim. Errors are logged
// and swallowed: a transient failure must never crash the game or mint codes.
async function releaseExpiredRewardsSafe() {
  try {
    return await releaseExpiredRewards(supabaseAdmin(), Date.now());
  } catch (err) {
    console.error('Game expired reward release failed:', (err && err.code) || 'unknown');
    return 0;
  }
}

function readyPoolQuery() {
  return supabaseAdmin()
    .from('coupons')
    .select(GAME_COUPON_COLUMNS)
    // Ready-only filter before limiting: assigned rows must never hide the
    // available codes below them. Newest rows first so a freshly generated
    // batch is handed out before leftover codes from an older one.
    .like('description', `${POOL_AVAILABLE}%`)
    .eq('active', true)
    // Unused only: partially used legacy shared codes must never be claimed.
    .eq('usageCount', 0)
    .order('id', { ascending: false })
    .limit(1000);
}

// Cheap read that does not consume any claim counters. If the coupon table is
// temporarily unreachable, the game still starts and simply promises no reward.
async function poolHasReward() {
  try {
    await releaseExpiredRewardsSafe();
    const { data, error } = await readyPoolQuery();
    if (error) throw error;
    const today = cairoDateString();
    return (Array.isArray(data) ? data : []).some((row) => isAvailablePoolRow(row, today));
  } catch (err) {
    console.error('Game reward pool lookup failed:', (err && err.code) || 'unknown');
    return false;
  }
}

// Atomically assign one single-use code from the newest ready batch to this
// visitor. The update is a compare-and-swap on the exact row state, so two
// concurrent winners can never receive the same code. Assigned rows keep
// usageLimit=1; checkout's atomic_place_order() consumes that one use.
async function pickFromPool(visitorId) {
  const vh = visitorHash(visitorId);
  await releaseExpiredRewardsSafe();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const today = cairoDateString();
    const { data, error } = await readyPoolQuery();
    if (error) throw error;
    const ready = (Array.isArray(data) ? data : []).filter((row) => isAvailablePoolRow(row, today));
    if (!ready.length) return null;
    const newest = parsePoolDescription(ready[0].description);
    const batch = newest && newest.batch;
    const batchRows = batch
      ? ready.filter((row) => {
        const parsed = parsePoolDescription(row.description);
        return parsed && parsed.batch === batch;
      })
      : ready;
    const chosen = batchRows[Math.floor(Math.random() * batchRows.length)];
    const parsed = parsePoolDescription(chosen.description);
    if (!parsed || parsed.state !== 'available') continue;
    const { data: updated, error: updErr } = await supabaseAdmin()
      .from('coupons')
      .update({
        description: assignedDescription(parsed.batch, vh, Date.now()),
        usageLimit: GAME_CODE_USE_LIMIT,
      })
      .eq('id', chosen.id)
      .eq('description', chosen.description)
      .eq('active', true)
      .eq('usageCount', 0)
      .select(GAME_COUPON_COLUMNS)
      .maybeSingle();
    if (updErr) throw updErr;
    if (updated) return { code: updated.code, ...rewardDetails(updated) };
  }
  return null;
}

async function loadGameConfig() {
  try {
    const { data, error } = await supabaseAdmin()
      .from('coupons')
      .select('id,code,description,active')
      .eq('code', GAME_CONFIG_CODE)
      .limit(1);
    if (error) throw error;
    const row = Array.isArray(data) ? data.find(isGameConfigRow) || data[0] || null : data || null;
    return parseGameConfigRow(row);
  } catch (err) {
    console.error('Game config lookup failed:', (err && err.code) || 'unknown');
    return { ...DEFAULT_GAME_CONFIG };
  }
}

async function startGame(req, res) {
  const cookies = parseCookies(req);
  let visitorId = decodeVisitor(cookies[VISITOR_COOKIE]);
  if (!visitorId) {
    visitorId = crypto.randomBytes(16).toString('hex');
    setVisitorCookie(res, encodeVisitor(visitorId));
  }
  const config = await loadGameConfig();
  if (config.enabled === false) {
    return json(res, 200, { token: '', rewardAvailable: false, rewardLocked: false, enabled: false, applicable: true, scope: 'all' });
  }
  const activeReward = await findActiveReward(visitorId, cookies);
  if (activeReward) {
    return json(res, 200, {
      token: '',
      // The visitor has a claimable reward (their held code), even if the
      // shared ready pool is empty; rewardLocked tells the client to show it.
      rewardAvailable: true,
      rewardLocked: true,
      enabled: true,
      applicable: true,
      scope: 'all',
      activeReward,
      message: 'You already unlocked a discount. Use it in your order before playing again.',
    });
  }
  return json(res, 200, {
    token: makePlayToken(visitorId),
    rewardAvailable: await poolHasReward(),
    rewardLocked: false,
    enabled: true,
    applicable: true,
    scope: 'all',
  });
}

async function claimReward(req, res, body) {
  // Cheap crypto checks first: forged tokens and missing cookies never burn
  // the shared per-IP reward budget of legitimate shoppers on the same NAT.
  const cookies = parseCookies(req);
  const visitorId = decodeVisitor(cookies[VISITOR_COOKIE]);
  if (!visitorId) {
    return json(res, 403, { error: 'Please start the game before claiming a reward.' });
  }
  if (!verifyPlayToken(body && body.token, visitorId, Date.now())) {
    return json(res, 400, { error: 'This play session cannot be redeemed.' });
  }

  // One active unused reward per visitor: they must place an order with the
  // current code before winning another one (prevents pool farming).
  const existing = await findActiveReward(visitorId, cookies);
  if (existing) {
    if (!decodeRewardCode(cookies[REWARD_COOKIE], visitorId)) {
      setRewardCookie(res, encodeRewardCode(existing.code, visitorId));
    }
    return json(res, 200, {
      ...existing,
      alreadyClaimed: true,
    });
  }

  const ip = clientIp(req);
  const ipCheck = await rateLimitSharedStrict(`game:reward:ip:${ip}`, PER_IP_REWARDS, PER_IP_WINDOW_MS);
  if (!ipCheck.allowed) return tooMany(res, ipCheck.resetIn);

  const visitorKey = `game:reward:visitor:${visitorId}`;
  const tokenKey = `game:reward:token:${hashKey(body.token)}`;

  // Peek before consuming anything: an already-redeemed token, a visitor at the
  // cap, or an empty pool must not burn further counters on a retry.
  const [capPeek, tokenPeek] = await Promise.all([
    rateLimitPeekShared(visitorKey),
    rateLimitPeekShared(tokenKey),
  ]);
  if (capPeek.count >= MAX_REWARDS_PER_VISITOR) {
    return json(res, 429, { error: 'Reward limit reached for today. You can still play.' });
  }
  if (tokenPeek.count >= 1) {
    return json(res, 409, { error: 'This play session was already redeemed.' });
  }
  if (!(await poolHasReward())) {
    return json(res, 409, { error: 'This reward is no longer available.' });
  }

  // Reward issuance uses the strict shared limiter so provider outages fail
  // closed instead of multiplying caps across serverless/Worker isolates.
  // The coupon's own usageLimit and expiry stay the final backstop at checkout.
  const singleUse = await rateLimitSharedStrict(tokenKey, 1, PLAY_TOKEN_TTL_MS);
  if (!singleUse.allowed) {
    return singleUse.degraded
      ? json(res, 429, { error: 'Reward is temporarily unavailable. Please try again later.' })
      : json(res, 409, { error: 'This play session was already redeemed.' });
  }

  const cap = await rateLimitSharedStrict(visitorKey, MAX_REWARDS_PER_VISITOR, REWARD_WINDOW_MS);
  if (!cap.allowed) {
    return json(res, 429, { error: 'Reward limit reached for today. You can still play.' });
  }

  let reward;
  try {
    reward = await pickFromPool(visitorId);
  } catch (err) {
    console.error('Game reward claim failed:', (err && err.code) || 'unknown');
    return json(res, 500, { error: 'Could not claim the reward right now. Please try again.' });
  }
  if (!reward) {
    return json(res, 409, { error: 'This reward is no longer available.' });
  }
  setRewardCookie(res, encodeRewardCode(reward.code, visitorId));
  return json(res, 200, reward);
}

async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return json(res, 405, { error: 'Method not allowed' });
  }
  if (!enforceMutationOrigin(req, res)) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`game:route:${ip}`, ROUTE_MAX, ROUTE_WINDOW_MS);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try {
    body = await readBody(req, 4 * 1024);
  } catch (e) {
    return json(res, e.status || 400, { error: 'Invalid request body' });
  }
  if (!body || typeof body !== 'object') {
    return json(res, 400, { error: 'Invalid request body' });
  }
  if (body.action === 'status') {
    const config = await loadGameConfig();
    const enabled = config.enabled !== false;
    if (!enabled) {
      return json(res, 200, {
        enabled: false,
        applicable: true,
        scope: 'all',
        rewardAvailable: false,
        rewardLocked: false,
      });
    }
    // Prefetch a held reward for an existing signed visitor so reopening the
    // drawer on a later page load can show the offer without waiting.
    const cookies = parseCookies(req);
    const visitorId = decodeVisitor(cookies[VISITOR_COOKIE]);
    const activeReward = visitorId ? await findActiveReward(visitorId, cookies) : null;
    if (activeReward) {
      return json(res, 200, {
        enabled: true,
        applicable: true,
        scope: 'all',
        rewardAvailable: true,
        rewardLocked: true,
        activeReward,
        message: 'You already unlocked a discount. Use it in your order before playing again.',
      });
    }
    return json(res, 200, {
      enabled: true,
      applicable: true,
      scope: 'all',
      rewardAvailable: await poolHasReward(),
      rewardLocked: false,
    });
  }
  if (body.action === 'start') return startGame(req, res);
  if (body.action === 'reward') {
    const config = await loadGameConfig();
    if (config.enabled === false) return json(res, 409, { error: 'This game is currently unavailable.' });
    return claimReward(req, res, body);
  }
  return json(res, 400, { error: 'Unknown game action.' });
}

module.exports = handler;
module.exports._test = {
  VISITOR_COOKIE,
  REWARD_COOKIE,
  MIN_PLAY_MS,
  MAX_REWARDS_PER_VISITOR,
  encodeVisitor,
  decodeVisitor,
  encodeRewardCode,
  decodeRewardCode,
  makePlayToken,
  verifyPlayToken,
};
