'use strict';

/**
 * Admin "Game Discounts" pool management, mounted on the existing
 * /api/admin/coupons serverless function via __zshm_route=game.
 *
 *   GET    /api/admin/game-coupons             -> { coupons, stats, config }
 *   POST   /api/admin/game-coupons             -> generate a batch (max 500 single-use codes)
 *   POST   /api/admin/game-coupons             -> { action:'config', config:{ enabled } }
 *   POST   /api/admin/game-coupons             -> { action:'clear' } delete old pool codes
 *   PATCH  /api/admin/game-coupons             -> { id, active } pause/resume one code
 *   DELETE /api/admin/game-coupons             -> { id } delete an unused code
 *
 * All mutations require discounts.write; reads require discounts.read.
 */

const crypto = require('crypto');
const {
  json,
  applyCors,
  handleOptions,
  readBody,
  clientIp,
  rateLimitShared,
  tooMany,
  requirePerm,
  supabaseAdmin,
  cairoDateString,
} = require('../_lib');
const {
  GAME_CODE_USE_LIMIT,
  POOL_AVAILABLE,
  POOL_QUERY,
  GAME_CODE_RE,
  GAME_CONFIG_CODE,
  DEFAULT_GAME_CONFIG,
  GAME_COUPON_COLUMNS,
  parsePoolDescription,
  releaseExpiredRewards,
  parseGameConfigRow,
  serializeGameConfig,
  isGameConfigRow,
  makeBatchId,
  randomGameCode,
  poolStats,
} = require('../_game-pool');

const MAX_PER_BATCH = 500;
const MAX_AVAILABLE_POOL = 1000;
const MAX_LIST = 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function logError(action, err) {
  console.error(action, (err && err.code) || 'unknown');
}

function getId(req, body) {
  const q = (req.query && req.query.id) || (body && body.id) || '';
  const id = String(q).trim();
  return /^[1-9]\d{0,18}$/.test(id) ? id : '';
}

function datePlusDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function nextGameConfigId(rows) {
  const maxId = (Array.isArray(rows) ? rows : []).reduce((max, row) => {
    const n = Number(row && row.id);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return Math.max(Date.now(), maxId + 1);
}

async function loadGameConfig(sb) {
  const { data, error } = await sb.from('coupons')
    .select(GAME_COUPON_COLUMNS)
    .eq('code', GAME_CONFIG_CODE)
    .limit(1);
  if (error) throw error;
  const row = Array.isArray(data) ? data.find(isGameConfigRow) || data[0] || null : data || null;
  return { row, config: parseGameConfigRow(row) };
}

async function saveGameConfig(sb, config) {
  const existing = await loadGameConfig(sb);
  const record = {
    code: GAME_CONFIG_CODE,
    type: 'percentage',
    value: 1,
    discountValue: 1,
    // Always inactive as a coupon: enabled state lives in the JSON description,
    // so this internal config row can never be guessed and redeemed at checkout.
    active: false,
    description: serializeGameConfig(config),
    startDate: '2020-01-01',
    endDate: '2099-12-31',
    usageLimit: 1,
    usageCount: 0,
    minOrderAmount: 0,
    maxDiscount: null,
  };
  if (existing.row && existing.row.id != null) {
    const { data, error } = await sb.from('coupons').update(record).eq('id', existing.row.id).select(GAME_COUPON_COLUMNS).maybeSingle();
    if (error) throw error;
    return { row: data || { ...existing.row, ...record }, config: parseGameConfigRow({ ...existing.row, ...record }) };
  }
  const { data: lastRow, error: lastErr } = await sb.from('coupons').select('id').order('id', { ascending: false }).limit(1);
  if (lastErr) throw lastErr;
  const insert = { id: nextGameConfigId(lastRow), ...record, createdAt: new Date().toISOString() };
  const { data, error } = await sb.from('coupons').insert(insert).select(GAME_COUPON_COLUMNS).single();
  if (error) throw error;
  return { row: data, config: parseGameConfigRow(data) };
}

async function loadGameCoupons(sb) {
  // Recycle expired unused holds before loading so the dashboard stats and
  // list reflect codes that are ready to be won again.
  try {
    await releaseExpiredRewards(sb, Date.now());
  } catch (err) {
    logError('Game expired reward release failed:', err);
  }
  const { data, error } = await sb.from('coupons')
    .select(GAME_COUPON_COLUMNS)
    .like('description', POOL_QUERY)
    .order('id', { ascending: false })
    .limit(MAX_LIST);
  if (error) throw error;
  const all = Array.isArray(data) ? data : [];
  const rows = all.filter((r) => parsePoolDescription(r.description));
  // Load the config row with its own exact-code lookup so a full pool (or a
  // higher id on a newer pool batch) can never push it past MAX_LIST.
  const { config } = await loadGameConfig(sb);
  return {
    rows,
    stats: poolStats(rows, cairoDateString()),
    config,
  };
}

async function listGameCoupons(req, res) {
  const session = await requirePerm(req, res, 'discounts.read');
  if (!session) return;
  const check = await rateLimitShared(`admingamecouponread:${clientIp(req)}`, 120, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { rows, stats, config } = await loadGameCoupons(supabaseAdmin());
    return json(res, 200, { coupons: rows, stats, config });
  } catch (err) {
    logError('Game coupon list failed:', err);
    return json(res, 500, { error: 'Could not load game discounts' });
  }
}

function validateBatchInput(body) {
  const input = body && typeof body === 'object' ? body : {};
  let type = 'percentage';
  if (input.type !== undefined && input.type !== null && input.type !== '') {
    if (input.type !== 'percentage' && input.type !== 'fixed') return null;
    type = input.type;
  }
  // `percentage` is kept as a legacy alias for callers from the first release.
  const rawValue = input.value !== undefined && input.value !== null && input.value !== ''
    ? input.value
    : input.percentage;
  const value = Number(rawValue);
  if (rawValue === '' || rawValue === null || rawValue === undefined ||
      !Number.isFinite(value) || value <= 0 ||
      Math.round(value * 100) !== value * 100) {
    return null;
  }
  if (type === 'percentage' && value > 100) return null;
  if (type === 'fixed' && value > 10000000) return null;
  const count = input.count === undefined || input.count === '' || input.count === null
    ? MAX_PER_BATCH
    : Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PER_BATCH) return null;

  const today = cairoDateString();
  const startDate = input.startDate || today;
  const endDate = input.endDate || datePlusDays(startDate, 30);
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) return null;
  let minOrderAmount = 0;
  if (input.minOrderAmount !== undefined && input.minOrderAmount !== null && input.minOrderAmount !== '') {
    const n = Number(input.minOrderAmount);
    if (!Number.isFinite(n) || n < 0 || n > 10000000) return null;
    minOrderAmount = n;
  }
  let maxDiscount = null;
  if (input.maxDiscount !== undefined && input.maxDiscount !== null && input.maxDiscount !== '') {
    const n = Number(input.maxDiscount);
    if (!Number.isFinite(n) || n < 0 || n > 10000000) return null;
    if (n > 0) maxDiscount = n;
  }
  // Generating a new batch starts distribution from it: old ready codes are
  // paused by default. An explicit `mode: 'add'` keeps the old ready codes as a
  // backup, but rewards still prefer the newest batch first.
  const mode = input.mode === 'add' ? 'add' : 'replace';
  return { type, value, count, startDate, endDate, mode, minOrderAmount, maxDiscount };
}

function validateConfigInput(body) {
  const input = body && typeof body === 'object' ? body : {};
  return { config: { enabled: input.enabled !== false } };
}

async function updateConfig(req, res, body) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;
  const check = await rateLimitShared(`adminwrite:${clientIp(req)}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);
  const parsed = validateConfigInput(body && body.config ? body.config : body);
  if (parsed.error) return json(res, 422, { error: parsed.error });
  try {
    const sb = supabaseAdmin();
    const { config } = await saveGameConfig(sb, parsed.config);
    const payload = await loadGameCoupons(sb);
    return json(res, 200, { success: true, config, stats: payload.stats, coupons: payload.rows });
  } catch (err) {
    logError('Game config update failed:', err);
    return json(res, 500, { error: 'Could not save game discount settings' });
  }
}

async function generateBatch(req, res, body) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;
  const check = await rateLimitShared(`adminwrite:${clientIp(req)}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  const input = validateBatchInput(body);
  if (!input) {
    return json(res, 422, {
      error: 'Enter a percentage (0-100) or fixed amount in EGP, 1-500 codes, and a valid expiry window.',
    });
  }

  try {
    const sb = supabaseAdmin();
    const { stats: before, rows } = await loadGameCoupons(sb);
    if (input.mode === 'add' && before.available + input.count > MAX_AVAILABLE_POOL) {
      return json(res, 409, {
        error: `At most ${MAX_AVAILABLE_POOL} unused game codes can be available at once. Generate a new batch to rotate them.`,
      });
    }

    // Find the highest existing id so batch ids never collide with earlier rows.
    const { data: lastRow, error: lastErr } = await sb.from('coupons')
      .select('id').order('id', { ascending: false }).limit(1);
    if (lastErr) throw lastErr;
    const maxId = Array.isArray(lastRow) && lastRow[0] && Number.isFinite(Number(lastRow[0].id))
      ? Number(lastRow[0].id)
      : 0;
    const baseId = Math.max(Date.now(), maxId + 1);
    const existingCodes = new Set(rows.map((r) => r.code));

    let created = null;
    let insertErr = null;
    for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
      const batchId = makeBatchId(crypto);
      const description = POOL_AVAILABLE + batchId;
      const codes = [];
      while (codes.length < input.count) {
        const code = randomGameCode(crypto);
        if (existingCodes.has(code)) continue;
        existingCodes.add(code);
        codes.push(code);
      }
      const records = codes.map((code, i) => ({
        id: baseId + i,
        code,
        type: input.type,
        value: input.value,
        discountValue: input.value,
        active: true,
        description,
        startDate: input.startDate,
        endDate: input.endDate,
        usageLimit: GAME_CODE_USE_LIMIT,
        usageCount: 0,
        minOrderAmount: input.minOrderAmount,
        maxDiscount: input.maxDiscount,
        createdAt: new Date().toISOString(),
      }));
      const result = await sb.from('coupons').insert(records).select(GAME_COUPON_COLUMNS);
      if (result.error) {
        // A code collision (SQLSTATE 23505) is retried with a new batch.
        if (result.error.code === '23505' && attempt < 2) continue;
        insertErr = result.error;
      } else {
        created = result.data || [];
      }
    }
    if (insertErr) throw insertErr;
    if (!created) return json(res, 500, { error: 'Could not generate unique game codes. Please retry.' });

    let deactivated = 0;
    if (input.mode === 'replace') {
      const newBatch = parsePoolDescription(created[0] && created[0].description);
      const oldAvailable = rows.filter((r) => {
        const parsed = parsePoolDescription(r.description);
        // Pause every old available-tagged row, including legacy shared rows
        // that were already used. This retires old unlimited codes as soon as
        // the owner rotates to a fresh single-use batch.
        return parsed && parsed.state === 'available' &&
          (!newBatch || parsed.batch !== newBatch.batch);
      });
      if (oldAvailable.length) {
        const ids = oldAvailable.map((r) => r.id);
        const upd = await sb.from('coupons').update({ active: false }).in('id', ids).eq('active', true);
        if (upd.error) throw upd.error;
        deactivated = ids.length;
      }
    }

    const { stats } = await loadGameCoupons(sb);
    return json(res, 200, {
      success: true,
      createdCount: created.length,
      codes: created.map((c) => c.code),
      deactivated,
      stats,
    });
  } catch (err) {
    logError('Game coupon batch failed:', err);
    const msg = err && err.code === '23505'
      ? 'A generated code already exists. Please retry.'
      : 'Could not generate game discounts';
    return json(res, err && err.code === '23505' ? 409 : 500, { error: msg });
  }
}

async function updateGameCoupon(req, res, body) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;
  const check = await rateLimitShared(`adminwrite:${clientIp(req)}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  const id = getId(req, body);
  const active = body && body.active;
  if (!id || typeof active !== 'boolean') {
    return json(res, 400, { error: 'A game discount id and active flag are required' });
  }
  try {
    const sb = supabaseAdmin();
    const { data: existing, error: findErr } = await sb.from('coupons')
      .select(GAME_COUPON_COLUMNS).eq('id', id).maybeSingle();
    if (findErr) throw findErr;
    if (!existing || !parsePoolDescription(existing.description)) {
      return json(res, 404, { error: 'Game discount not found' });
    }
    const { error } = await sb.from('coupons').update({ active }).eq('id', id);
    if (error) throw error;
    const { data: fresh } = await sb.from('coupons')
      .select(GAME_COUPON_COLUMNS).eq('id', id).maybeSingle();
    const { stats } = await loadGameCoupons(sb);
    return json(res, 200, { success: true, coupon: fresh, stats });
  } catch (err) {
    logError('Game coupon update failed:', err);
    return json(res, 500, { error: 'Could not update game discount' });
  }
}

async function deleteGameCoupon(req, res, body) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;
  const check = await rateLimitShared(`adminwrite:${clientIp(req)}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  const id = getId(req, body);
  if (!id) return json(res, 400, { error: 'A game discount id is required' });
  try {
    const sb = supabaseAdmin();
    const { data: coupon, error: findErr } = await sb.from('coupons')
      .select('id,code,description,usageCount').eq('id', id).maybeSingle();
    if (findErr) throw findErr;
    if (!coupon) return json(res, 404, { error: 'Game discount not found' });
    const parsed = parsePoolDescription(coupon.description);
    if (!parsed) return json(res, 404, { error: 'Game discount not found' });
    if (parsed.state !== 'available' || Number(coupon.usageCount || 0) > 0) {
      return json(res, 409, { error: 'Only unused game codes can be deleted.' });
    }
    // Same open-order guard as the regular discount console.
    const { data: orders, error: ordersErr } = await sb.from('orders')
      .select('id,status').eq('discountCode', coupon.code);
    if (ordersErr) throw ordersErr;
    const openOrders = (orders || []).filter(
      (o) => String(o.status || '').toLowerCase() !== 'cancelled'
    );
    if (openOrders.length) {
      return json(res, 409, {
        error: 'This code is used by open orders and cannot be deleted.',
      });
    }
    const { error } = await sb.from('coupons').delete().eq('id', id);
    if (error) {
      if (error.code === '23503') {
        return json(res, 409, { error: 'This code is used by open orders and cannot be deleted.' });
      }
      throw error;
    }
    const { stats } = await loadGameCoupons(sb);
    return json(res, 200, { success: true, stats });
  } catch (err) {
    logError('Game coupon delete failed:', err);
    return json(res, 500, { error: 'Could not delete game discount' });
  }
}

async function clearGameCoupons(req, res) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;
  const check = await rateLimitShared(`adminwrite:${clientIp(req)}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);
  try {
    const sb = supabaseAdmin();
    const { rows } = await loadGameCoupons(sb);
    if (!rows.length) {
      const { stats } = await loadGameCoupons(sb);
      return json(res, 200, { success: true, deleted: 0, kept: 0, stats });
    }
    const codes = rows.map((r) => r.code);
    // Preserve the coupon invariant: a code referenced by a non-cancelled order
    // is never deleted. It is paused instead so it cannot be handed out again.
    const { data: orders, error: ordersErr } = await sb.from('orders')
      .select('id,status,discountCode').in('discountCode', codes);
    if (ordersErr) throw ordersErr;
    const protectedCodes = new Set(
      (orders || [])
        .filter((o) => String((o && o.status) || '').toLowerCase() !== 'cancelled')
        .map((o) => String((o && o.discountCode) || '').trim())
        .filter(Boolean)
    );
    const kept = rows.filter((r) => protectedCodes.has(String(r.code || '').trim()));
    const removable = rows.filter((r) => !protectedCodes.has(String(r.code || '').trim()));
    if (removable.length) {
      const del = await sb.from('coupons').delete().in('id', removable.map((r) => r.id));
      if (del.error) throw del.error;
    }
    const activeKeptIds = kept.filter((r) => r.active === true).map((r) => r.id);
    if (activeKeptIds.length) {
      const upd = await sb.from('coupons').update({ active: false }).in('id', activeKeptIds);
      if (upd.error) throw upd.error;
    }
    const { stats } = await loadGameCoupons(sb);
    return json(res, 200, { success: true, deleted: removable.length, kept: kept.length, stats });
  } catch (err) {
    logError('Game coupon clear failed:', err);
    return json(res, 500, { error: 'Could not delete old game codes' });
  }
}

module.exports = async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method === 'GET') return listGameCoupons(req, res);
  let body = {};
  if (req.method === 'POST' || req.method === 'PATCH') {
    try {
      body = await readBody(req, 32 * 1024);
    } catch (e) {
      return json(res, e.status || 400, { error: 'Invalid request body' });
    }
  } else if (req.method === 'DELETE') {
    try { body = await readBody(req, 8 * 1024); } catch { /* tolerated */ }
  } else {
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE, OPTIONS');
    return json(res, 405, { error: 'Method not allowed' });
  }
  if (req.method === 'POST') {
    if (body && body.action === 'config') return updateConfig(req, res, body);
    if (body && body.action === 'clear') return clearGameCoupons(req, res);
    return generateBatch(req, res, body);
  }
  if (req.method === 'PATCH') {
    if (body && body.action === 'config') return updateConfig(req, res, body);
    return updateGameCoupon(req, res, body);
  }
  return deleteGameCoupon(req, res, body);
};

module.exports._test = {
  MAX_PER_BATCH,
  MAX_AVAILABLE_POOL,
  validateBatchInput,
  validateConfigInput,
  parseGameConfigRow,
  serializeGameConfig,
  GAME_CODE_RE,
  randomGameCode,
};
