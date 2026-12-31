'use strict';

/**
 * Shared contract for the "Game Discounts" pool.
 *
 * Game coupons are ordinary rows in `public.coupons` tagged in `description`
 * so no schema migration is needed:
 *
 *   ZASHM_GAME:available:<batchId>  — generated, not yet handed to a player
 *   ZASHM_GAME:assigned:<batchId>:<assignedAtMs>:<visitorHash>
 *                                   — claimed by one winner for a hold window
 *
 * Every coupon uses the owner's chosen percentage or fixed-amount discount and
 * a code of the form PLAYXXXXXXXX. Each code is single-use: a winner atomically
 * claims an available row (description moves from `available` to the assigned
 * tag above), and checkout consumes it once. A claimed reward is held for the
 * winner for GAME_REWARD_HOLD_MS (24 hours); if they do not use it in an order,
 * releaseExpiredRewards() puts the row back into the available pool so another
 * winner can claim it. Checkout (`api/orders.js` +
 * `supabase/atomic_place_order.sql`) remains the final authority and increments
 * usageCount atomically.
 *
 * Legacy `ZASHM_GAME:assigned:<batch>[:<visitorHash>]` tags from earlier
 * single-use batches are still parsed for existing rows, but they carry no
 * timestamp so they are treated as expired and recycled safely.
 */

const GAME_CODE_USE_LIMIT = 1;
// A won code stays reserved for its winner for 24 hours. Unused codes then
// return to the available pool so another player can win them.
const GAME_REWARD_HOLD_MS = 24 * 60 * 60 * 1000;
// Warn the admin once only 10% (or less) of a batch's codes remain unclaimed.
const LOW_STOCK_RATIO = 0.1;
const POOL_AVAILABLE = 'ZASHM_GAME:available:';
const POOL_ASSIGNED = 'ZASHM_GAME:assigned:';
const POOL_QUERY = 'ZASHM_GAME:%';
const BATCH_RE = /^[a-f0-9]{12}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const GAME_CODE_RE = /^PLAY[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
const GAME_CONFIG_CODE = 'ZASHMGAMECONFIG';
const GAME_CONFIG_DESCRIPTION = 'ZASHM_GAME:config:v1';
const DEFAULT_GAME_CONFIG = { enabled: true };
const GAME_COUPON_COLUMNS = [
  'id', 'code', 'type', 'value', 'discountValue', 'active', 'description',
  'startDate', 'endDate', 'usageLimit', 'usageCount', 'minOrderAmount', 'maxDiscount',
].join(', ');

function parsePoolDescription(description) {
  if (typeof description !== 'string') return null;
  if (description.startsWith(POOL_AVAILABLE)) {
    const batch = description.slice(POOL_AVAILABLE.length);
    return BATCH_RE.test(batch) ? { state: 'available', batch } : null;
  }
  if (description.startsWith(POOL_ASSIGNED)) {
    const rest = description.slice(POOL_ASSIGNED.length);
    const batch = rest.slice(0, 12);
    if (!BATCH_RE.test(batch)) return null;
    // New format: ":<assignedAtMs>:<visitorHash>" binds the reward to one
    // visitor and records when the hold started. Legacy rows have only
    // ":<visitorHash>" (or nothing) and no timestamp.
    const tail = rest.slice(12);
    let visitorHash = null;
    let assignedAt = null;
    if (tail) {
      if (!tail.startsWith(':')) return null;
      const parts = tail.slice(1).split(':');
      if (parts.length === 1) {
        if (!/^[a-f0-9]{12}$/.test(parts[0])) return null;
        visitorHash = parts[0];
      } else if (parts.length === 2) {
        if (!/^\d{10,16}$/.test(parts[0]) || !/^[a-f0-9]{12}$/.test(parts[1])) return null;
        assignedAt = Number(parts[0]);
        if (!Number.isSafeInteger(assignedAt) || assignedAt <= 0) return null;
        visitorHash = parts[1];
      } else {
        return null;
      }
    }
    return { state: 'assigned', batch, visitorHash, assignedAt };
  }
  return null;
}

// A claimed reward with no timestamp is legacy data with no hold information,
// so it is treated as expired and recycled rather than locking a code forever.
function assignedHoldExpired(parsed, now = Date.now()) {
  if (!parsed || parsed.state !== 'assigned') return false;
  if (!parsed.assignedAt) return true;
  return now >= parsed.assignedAt + GAME_REWARD_HOLD_MS;
}

function parseGameConfigRow(row) {
  if (!row || typeof row !== 'object') return { ...DEFAULT_GAME_CONFIG };
  const desc = typeof row.description === 'string' ? row.description : '';
  if (!desc.startsWith(GAME_CONFIG_DESCRIPTION)) return { ...DEFAULT_GAME_CONFIG };
  const raw = desc.slice(GAME_CONFIG_DESCRIPTION.length).replace(/^\n/, '');
  if (!raw) return { ...DEFAULT_GAME_CONFIG };
  try {
    const parsed = JSON.parse(raw);
    return { enabled: parsed && parsed.enabled === false ? false : true };
  } catch {
    return { ...DEFAULT_GAME_CONFIG };
  }
}

function serializeGameConfig(config) {
  const safe = config && typeof config === 'object' ? config : {};
  return GAME_CONFIG_DESCRIPTION + '\n' + JSON.stringify({ enabled: safe.enabled !== false });
}

function isGameConfigRow(row) {
  return Boolean(row && typeof row.description === 'string' && row.description.startsWith(GAME_CONFIG_DESCRIPTION));
}

function makeBatchId(crypto) {
  return crypto.randomBytes(6).toString('hex');
}

// Rejection sampling: maps uniform bytes onto CODE_ALPHABET with no bias.
function randomGameCode(crypto) {
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let suffix = '';
  while (suffix.length < 8) {
    for (const byte of crypto.randomBytes(12)) {
      if (byte < limit) {
        suffix += CODE_ALPHABET[byte % CODE_ALPHABET.length];
        if (suffix.length === 8) break;
      }
    }
  }
  return `PLAY${suffix}`;
}

function poolStats(rows, today) {
  const stats = {
    total: rows.length, available: 0, assigned: 0, redeemed: 0, inactive: 0,
    lowStock: false, outOfStock: false, lowStockAt: 0, latestReady: 0,
  };
  const batches = new Map();
  const batchEntry = (batch, id) => {
    let entry = batches.get(batch);
    if (!entry) {
      entry = { ready: 0, assigned: 0, redeemed: 0, maxId: -Infinity };
      batches.set(batch, entry);
    }
    const n = Number(id);
    if (Number.isFinite(n) && n > entry.maxId) entry.maxId = n;
    return entry;
  };

  for (const row of rows) {
    const parsed = parsePoolDescription(row.description);
    if (!parsed) continue;
    const used = Number(row.usageCount || 0);
    // Single-use codes count as used as soon as checkout consumes one. Legacy
    // shared codes with any use are also treated as spent so they are never
    // offered to a new winner.
    if (used > 0) {
      stats.redeemed += 1;
      if (row.active === true) batchEntry(parsed.batch, row.id).redeemed += 1;
    } else if (!row.active || !(row.startDate <= today && row.endDate >= today)) {
      stats.inactive += 1;
    } else if (parsed.state === 'available') {
      stats.available += 1;
      batchEntry(parsed.batch, row.id).ready += 1;
    } else {
      stats.assigned += 1;
      batchEntry(parsed.batch, row.id).assigned += 1;
    }
  }

  // Warn once the newest distribution batch has only 10% (or fewer) of its
  // codes left unclaimed. Older batches' spent codes never skew this warning.
  const activeBatches = [...batches.entries()]
    .map(([batch, entry]) => ({
      batch,
      ...entry,
      inPlay: entry.ready + entry.assigned + entry.redeemed,
    }))
    .filter((entry) => entry.inPlay > 0)
    .sort((a, b) => (a.maxId - b.maxId) || a.batch.localeCompare(b.batch));
  const readyBatches = activeBatches.filter((entry) => entry.ready > 0);
  const focus = readyBatches.length ? readyBatches[readyBatches.length - 1] : null;
  if (focus) {
    stats.latestReady = focus.ready;
    stats.lowStockAt = Math.ceil(focus.inPlay * LOW_STOCK_RATIO);
    stats.lowStock = focus.ready <= stats.lowStockAt;
  }
  stats.outOfStock = stats.available === 0;
  return stats;
}

function assignedDescription(batch, visitorHash, assignedAt) {
  if (!visitorHash) return POOL_ASSIGNED + batch;
  if (Number.isFinite(assignedAt) && assignedAt > 0) {
    return `${POOL_ASSIGNED}${batch}:${Math.trunc(assignedAt)}:${visitorHash}`;
  }
  return `${POOL_ASSIGNED}${batch}:${visitorHash}`;
}

// Put expired, unused claimed rewards back into the available pool. Every
// update is a compare-and-swap on the exact row state (id + description +
// active + unused), so it can never race with a concurrent claim or checkout
// consuming the code. Returns the number of rows actually released.
async function releaseExpiredRewards(sb, now = Date.now()) {
  const { data, error } = await sb.from('coupons')
    .select(GAME_COUPON_COLUMNS)
    .like('description', `${POOL_ASSIGNED}%`)
    .eq('active', true)
    .eq('usageCount', 0)
    .order('id', { ascending: true })
    .limit(1000);
  if (error) throw error;
  const expired = (Array.isArray(data) ? data : []).filter((row) => {
    const parsed = parsePoolDescription(row && row.description);
    return parsed && parsed.state === 'assigned' && assignedHoldExpired(parsed, now);
  });
  let released = 0;
  for (const row of expired) {
    const parsed = parsePoolDescription(row.description);
    if (!parsed) continue;
    const { data: updated, error: updErr } = await sb.from('coupons')
      .update({ description: POOL_AVAILABLE + parsed.batch, usageLimit: GAME_CODE_USE_LIMIT })
      .eq('id', row.id)
      .eq('description', row.description)
      .eq('active', true)
      .eq('usageCount', 0)
      .select(GAME_COUPON_COLUMNS)
      .maybeSingle();
    if (updErr) throw updErr;
    if (updated) released += 1;
  }
  return released;
}

module.exports = {
  GAME_CODE_USE_LIMIT,
  GAME_REWARD_HOLD_MS,
  LOW_STOCK_RATIO,
  POOL_AVAILABLE,
  POOL_ASSIGNED,
  POOL_QUERY,
  GAME_CODE_RE,
  GAME_CONFIG_CODE,
  GAME_CONFIG_DESCRIPTION,
  DEFAULT_GAME_CONFIG,
  GAME_COUPON_COLUMNS,
  parsePoolDescription,
  assignedHoldExpired,
  releaseExpiredRewards,
  parseGameConfigRow,
  serializeGameConfig,
  isGameConfigRow,
  assignedDescription,
  makeBatchId,
  randomGameCode,
  poolStats,
};
