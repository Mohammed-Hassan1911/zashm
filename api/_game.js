'use strict';

/**
 * POST /api/game — server-authoritative reward issuance for the Match & Unlock
 * drawer game on product pages.
 *
 * The discount codes are NEVER embedded in the browser bundle. The owner
 * generates a pool of unique, single-use, percentage coupons in the admin
 * "Game Discounts" section. After a signed play token passes the win checks,
 * this route atomically claims one unclaimed coupon from that pool (compare-and-
 * swap on its description) and reveals only that code. api/orders.js remains
 * the final authority at checkout.
 *
 * Actions:
 *   { action: 'start' }         -> { token, rewardAvailable }
 *   { action: 'reward', token } -> { code }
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
  POOL_ASSIGNED,
  POOL_QUERY,
  GAME_COUPON_COLUMNS,
  parsePoolDescription,
  assignedDescription,
} = require('./_game-pool');

const VISITOR_COOKIE = 'zashm_game_vid';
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

function isAvailablePoolRow(row, today) {
  const parsed = parsePoolDescription(row && row.description);
  return Boolean(parsed && parsed.state === 'available' && couponIsRedeemable(row, today));
}

function isActiveAssignedReward(row, today, vh) {
  const parsed = parsePoolDescription(row && row.description);
  if (!parsed || parsed.state !== 'assigned') return false;
  // Only lock the visitor who owns this code. Legacy assigned codes (no hash)
  // cannot be attributed safely, so they don't block unrelated visitors.
  if (!parsed.visitorHash || parsed.visitorHash !== vh) return false;
  if (Number(row.usageCount || 0) !== 0) return false;
  if (row.active !== true) return false;
  const start = typeof row.startDate === 'string' ? row.startDate : String(row.startDate || '');
  const end = typeof row.endDate === 'string' ? row.endDate : String(row.endDate || '');
  return Boolean(start && end && start <= today && end >= today);
}

// One active, unused game reward per visitor: this prevents farming many codes
// by replaying the game before using a won code at checkout.
async function findActiveAssignedReward(visitorId) {
  const vh = visitorHash(visitorId);
  try {
    const { data, error } = await supabaseAdmin()
      .from('coupons')
      .select(GAME_COUPON_COLUMNS)
      .like('description', `${POOL_ASSIGNED}%`)
      .eq('active', true)
      .eq('usageCount', 0)
      .limit(20);
    if (error) throw error;
    const today = cairoDateString();
    const row = (Array.isArray(data) ? data : []).find((r) => isActiveAssignedReward(r, today, vh));
    if (!row) return null;
    return { code: row.code, percentage: Number.isFinite(Number(row.value ?? row.discountValue)) ? Number(row.value ?? row.discountValue) : null };
  } catch (err) {
    console.error('Game reward lookup failed:', (err && err.code) || 'unknown');
    return null;
  }
}

// Cheap read that does not consume any claim counters. If the coupon table is
// temporarily unreachable, the game still starts and simply promises no reward.
async function poolHasReward() {
  try {
    const { data, error } = await supabaseAdmin()
      .from('coupons')
      .select(GAME_COUPON_COLUMNS)
      .like('description', POOL_QUERY)
      .eq('active', true)
      .eq('usageCount', 0)
      .limit(5);
    if (error) throw error;
    const today = cairoDateString();
    return (Array.isArray(data) ? data : []).some((row) => isAvailablePoolRow(row, today));
  } catch (err) {
    console.error('Game reward pool lookup failed:', (err && err.code) || 'unknown');
    return false;
  }
}

// Atomic claim of an unclaimed game coupon. PostgREST UPDATE with a matching
// WHERE + SELECT returns a row only if this request won the row-level race:
// a concurrent claim sees usageCount/description already changed and skips it.
async function claimFromPool(visitorId) {
  const sb = supabaseAdmin();
  const today = cairoDateString();
  const vh = visitorHash(visitorId);
  // If every candidate in a snapshot was taken by a concurrent winner, take
  // one fresh snapshot before giving up.
  for (let round = 0; round < 2; round += 1) {
    const { data: candidates, error: listErr } = await sb.from('coupons')
      .select('code,description,type,value,discountValue,minOrderAmount,maxDiscount,active,startDate,endDate,usageLimit,usageCount')
      .like('description', POOL_QUERY)
      .eq('active', true)
      .eq('usageCount', 0)
      .limit(50);
    if (listErr) throw listErr;
    if (!Array.isArray(candidates) || !candidates.length) return null;

    // Shuffle so concurrent winners do not all contend on the same first code.
    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }

    for (const candidate of candidates) {
      const parsed = parsePoolDescription(candidate.description);
      if (!parsed || parsed.state !== 'available') continue;
      const { data: claimed, error: updErr } = await sb.from('coupons')
        .update({ description: assignedDescription(parsed.batch, vh) })
        .eq('code', candidate.code)
        .eq('description', candidate.description)
        .eq('active', true)
        .eq('usageCount', 0)
        .select('code,type,value,discountValue,minOrderAmount,maxDiscount,active,startDate,endDate,usageLimit,usageCount')
        .maybeSingle();
      if (updErr) throw updErr;
      if (claimed && couponIsRedeemable(claimed, today)) {
        const percentage = Number(claimed.value ?? claimed.discountValue);
        return {
          code: claimed.code,
          percentage: Number.isFinite(percentage) ? percentage : null,
        };
      }
    }
  }
  return null;
}

async function startGame(req, res) {
  const cookies = parseCookies(req);
  let visitorId = decodeVisitor(cookies[VISITOR_COOKIE]);
  if (!visitorId) {
    visitorId = crypto.randomBytes(16).toString('hex');
    setVisitorCookie(res, encodeVisitor(visitorId));
  }
  const activeReward = await findActiveAssignedReward(visitorId);
  if (activeReward) {
    return json(res, 200, {
      token: '',
      rewardAvailable: false,
      rewardLocked: true,
      activeReward: { code: activeReward.code, percentage: activeReward.percentage },
      message: 'You already unlocked a discount. Use it in your order before playing again.',
      messageAr: 'لديك خصم جاهز بالفعل. استخدمه في طلبك أولاً ثم يمكنك اللعب مرة أخرى.',
    });
  }
  return json(res, 200, {
    token: makePlayToken(visitorId),
    rewardAvailable: await poolHasReward(),
    rewardLocked: false,
  });
}

async function claimReward(req, res, body) {
  // Cheap crypto checks first: forged tokens and missing cookies never burn
  // the shared per-IP reward budget of legitimate shoppers on the same NAT.
  const visitorId = decodeVisitor(parseCookies(req)[VISITOR_COOKIE]);
  if (!visitorId) {
    return json(res, 403, { error: 'Please start the game before claiming a reward.' });
  }
  if (!verifyPlayToken(body && body.token, visitorId, Date.now())) {
    return json(res, 400, { error: 'This play session cannot be redeemed.' });
  }

  // One active unused reward per visitor: they must place an order with the
  // current code before winning another one (prevents pool farming).
  const existing = await findActiveAssignedReward(visitorId);
  if (existing) {
    return json(res, 200, {
      code: existing.code,
      percentage: existing.percentage,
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
    reward = await claimFromPool(visitorId);
  } catch (err) {
    console.error('Game reward claim failed:', (err && err.code) || 'unknown');
    return json(res, 500, { error: 'Could not claim the reward right now. Please try again.' });
  }
  if (!reward) {
    // A concurrent tab may have claimed for the same visitor in this window.
    const concurrent = await findActiveAssignedReward(visitorId);
    if (concurrent) return json(res, 200, { code: concurrent.code, percentage: concurrent.percentage, alreadyClaimed: true });
    return json(res, 409, { error: 'This reward is no longer available.' });
  }
  return json(res, 200, { code: reward.code, percentage: reward.percentage });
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
  if (body.action === 'start') return startGame(req, res);
  if (body.action === 'reward') return claimReward(req, res, body);
  return json(res, 400, { error: 'Unknown game action.' });
}

module.exports = handler;
module.exports._test = {
  VISITOR_COOKIE,
  MIN_PLAY_MS,
  MAX_REWARDS_PER_VISITOR,
  encodeVisitor,
  decodeVisitor,
  makePlayToken,
  verifyPlayToken,
};
