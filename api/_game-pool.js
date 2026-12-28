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
 * each code can be redeemed by up to GAME_CODE_USE_LIMIT customers. Checkout
 * (`api/orders.js` + `supabase/atomic_place_order.sql`) remains the final
 * authority and increments usageCount atomically.
 *
 * Legacy `ZASHM_GAME:assigned:<batch>[:<visitorHash>]` tags from earlier
 * single-use batches are still parsed for existing rows.
 */

const GAME_CODE_USE_LIMIT = 100;
const POOL_AVAILABLE = 'ZASHM_GAME:available:';
const POOL_ASSIGNED = 'ZASHM_GAME:assigned:';
const POOL_QUERY = 'ZASHM_GAME:%';
const BATCH_RE = /^[a-f0-9]{12}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const GAME_CODE_RE = /^PLAY[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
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
  GAME_COUPON_COLUMNS,
  parsePoolDescription,
  assignedDescription,
  makeBatchId,
  randomGameCode,
  poolStats,
};
