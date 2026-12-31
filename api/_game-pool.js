'use strict';

/**
 * Shared contract for the "Game Discounts" pool.
 *
 * Game coupons are ordinary rows in `public.coupons` tagged in `description`
 * so no schema migration is needed:
 *
 *   ZASHM_GAME:available:<batchId>  — generated, not yet handed to a player
 *   ZASHM_GAME:assigned:<batchId>   — atomically claimed by one winning player
 *
 * Every coupon is percentage-based with the owner's chosen value and a code of
 * the form PLAYXXXXXXXX. Each code is single-use: a winner atomically claims an
 * available row (description moves from `available` to `assigned:<batch>:<vh>`),
 * and checkout consumes it once. Checkout (`api/orders.js` +
 * `supabase/atomic_place_order.sql`) remains the final authority and increments
 * usageCount atomically.
 *
 * Legacy `ZASHM_GAME:assigned:<batch>[:<visitorHash>]` tags from earlier
 * single-use batches are still parsed for existing rows, and old shared rows
 * are safely converted to single-use when a winner claims them.
 */

const GAME_CODE_USE_LIMIT = 1;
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
const DEFAULT_GAME_CONFIG = { enabled: true, scope: 'all', productIds: [], categories: [] };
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
    // Optional ":<visitorHash>" suffix binds a claimed code to one visitor so the
    // same shopper can't farm multiple active codes before using one at checkout.
    const tail = rest.slice(12);
    let visitorHash = null;
    if (tail) {
      if (!tail.startsWith(':')) return null;
      visitorHash = tail.slice(1);
      if (!/^[a-f0-9]{12}$/.test(visitorHash)) return null;
    }
    return { state: 'assigned', batch, visitorHash };
  }
  return null;
}

function parseGameConfigRow(row) {
  if (!row || typeof row !== 'object') return { ...DEFAULT_GAME_CONFIG };
  const desc = typeof row.description === 'string' ? row.description : '';
  if (!desc.startsWith(GAME_CONFIG_DESCRIPTION)) return { ...DEFAULT_GAME_CONFIG };
  const raw = desc.slice(GAME_CONFIG_DESCRIPTION.length).replace(/^\n/, '');
  if (!raw) return { ...DEFAULT_GAME_CONFIG };
  try {
    const parsed = JSON.parse(raw);
    const scope = parsed && ['all', 'categories', 'products'].includes(parsed.scope) ? parsed.scope : 'all';
    const productIds = Array.isArray(parsed && parsed.productIds)
      ? [...new Set(parsed.productIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200)
      : [];
    const categories = Array.isArray(parsed && parsed.categories)
      ? [...new Set(parsed.categories.map((v) => String(v || '').trim()).filter(Boolean))].slice(0, 50)
      : [];
    return {
      enabled: parsed && parsed.enabled === false ? false : true,
      scope,
      productIds,
      categories,
    };
  } catch {
    return { ...DEFAULT_GAME_CONFIG };
  }
}

function serializeGameConfig(config) {
  const safe = config && typeof config === 'object' ? config : {};
  const normalized = {
    enabled: safe.enabled !== false,
    scope: ['all', 'categories', 'products'].includes(safe.scope) ? safe.scope : 'all',
    productIds: Array.isArray(safe.productIds)
      ? [...new Set(safe.productIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200)
      : [],
    categories: Array.isArray(safe.categories)
      ? [...new Set(safe.categories.map((v) => String(v || '').trim()).filter(Boolean))].slice(0, 50)
      : [],
  };
  return GAME_CONFIG_DESCRIPTION + '\n' + JSON.stringify(normalized);
}

function isGameConfigRow(row) {
  return Boolean(row && typeof row.description === 'string' && row.description.startsWith(GAME_CONFIG_DESCRIPTION));
}

function gameCouponAppliesToProduct(config, product, category) {
  const cfg = config && typeof config === 'object' ? config : DEFAULT_GAME_CONFIG;
  if (cfg.scope === 'categories') {
    const cat = String(category || (product && product.category) || '').trim().toLowerCase();
    const allowed = Array.isArray(cfg.categories) ? cfg.categories.map((v) => String(v).trim().toLowerCase()).filter(Boolean) : [];
    return allowed.length > 0 ? allowed.includes(cat) : false;
  }
  if (cfg.scope === 'products') {
    const id = Number(product && (product.id ?? product.productId));
    const allowed = Array.isArray(cfg.productIds) ? cfg.productIds.map((n) => Number(n)) : [];
    return Number.isInteger(id) && id > 0 ? allowed.includes(id) : false;
  }
  return true;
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

function assignedDescription(batch, visitorHash) {
  return POOL_ASSIGNED + batch + (visitorHash ? `:${visitorHash}` : '');
}

module.exports = {
  GAME_CODE_USE_LIMIT,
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
  parseGameConfigRow,
  serializeGameConfig,
  isGameConfigRow,
  gameCouponAppliesToProduct,
  assignedDescription,
  makeBatchId,
  randomGameCode,
  poolStats,
};
