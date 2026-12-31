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
 * the form PLAYXXXXXXXX. Codes are shared: each winner receives one from the
 * ready pool (preferring the least-used codes so the batch spreads evenly), and
 * each code stays valid for up to GAME_CODE_USE_LIMIT redemptions — effectively
 * unlimited without changing the SQL checkout functions. Checkout
 * (`api/orders.js` + `supabase/atomic_place_order.sql`) remains the final
 * authority and increments usageCount atomically.
 *
 * Legacy `ZASHM_GAME:assigned:<batch>[:<visitorHash>]` tags from earlier
 * single-use batches are still parsed for existing rows.
 */

// The SQL checkout functions treat usageLimit=0 as "no uses remaining", so an
// effectively unlimited shared code uses the largest value accepted by the
// admin coupon validator (1,000,000) instead of a NULL/0 semantics change.
const GAME_CODE_USE_LIMIT = 1000000;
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
  const stats = { total: rows.length, available: 0, assigned: 0, redeemed: 0, inactive: 0 };
  for (const row of rows) {
    const parsed = parsePoolDescription(row.description);
    if (!parsed) continue;
    const used = Number(row.usageCount || 0);
    const limit = Number(row.usageLimit || 0);
    // Shared codes stay in the available pool until their usage limit is spent.
    if (limit > 0 && used >= limit) stats.redeemed += 1;
    else if (!row.active || !(row.startDate <= today && row.endDate >= today)) stats.inactive += 1;
    else if (parsed.state === 'available') stats.available += 1;
    else stats.assigned += 1;
  }
  return stats;
}

function assignedDescription(batch, visitorHash) {
  return POOL_ASSIGNED + batch + (visitorHash ? `:${visitorHash}` : '');
}

module.exports = {
  GAME_CODE_USE_LIMIT,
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
