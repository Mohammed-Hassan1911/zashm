'use strict';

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
  validateBundlePayload,
  normalizeBundleRow,
} = require('../_lib');

function getId(req, body) {
  const q = (req.query && req.query.id) || (body && body.id) || '';
  const id = String(q).trim();
  return /^[1-9]\d{0,18}$/.test(id) ? id : '';
}

function logBundleError(action, err) {
  console.error(action, (err && err.code) || 'unknown');
}

const BUNDLE_COLUMNS = 'id,name,items,"bundlePrice",active,"startDate","endDate","createdAt","updatedAt"';

async function listBundles(req, res) {
  const session = await requirePerm(req, res, 'discounts.read');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminbundleread:${ip}`, 120, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  res.setHeader('Cache-Control', 'no-store');
  try {
    const sb = supabaseAdmin();
    const { data, error } = await sb.from('bundles').select(BUNDLE_COLUMNS).order('id', { ascending: false });
    if (error) throw error;
    const bundles = (Array.isArray(data) ? data : []).map(normalizeBundleRow).filter(Boolean);
    return json(res, 200, { bundles });
  } catch (err) {
    logBundleError('Bundle list failed:', err);
    return json(res, 500, { error: 'Could not load bundles' });
  }
}

async function createBundle(req, res) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try { body = await readBody(req, 32 * 1024); }
  catch (e) { return json(res, e.status || 400, { error: e.message }); }

  const input = (body && body.bundle) || body || {};
  const b = validateBundlePayload(input);
  if (!b) return json(res, 422, { error: 'Invalid bundle data. Need a name, 2+ products, and a bundle price.' });

  try {
    const sb = supabaseAdmin();
    // id/timestamps are database-owned: a caller must never pick a primary key
    // or backdate a privileged row.
    const record = {
      name: b.name,
      items: b.items,
      bundlePrice: b.bundlePrice,
      active: b.active,
      startDate: b.startDate,
      endDate: b.endDate,
    };
    const { data, error } = await sb.from('bundles').insert([record]).select(BUNDLE_COLUMNS).single();
    if (error) throw error;
    return json(res, 200, { success: true, bundle: normalizeBundleRow(data) || data });
  } catch (err) {
    logBundleError('Bundle create failed:', err);
    return json(res, 500, { error: 'Could not save bundle' });
  }
}

async function updateBundle(req, res) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try { body = await readBody(req, 32 * 1024); }
  catch (e) { return json(res, e.status || 400, { error: e.message }); }

  const id = getId(req, body);
  const updates = (body && body.updates) || {};
  if (!id) return json(res, 400, { error: 'Bundle id is required' });

  try {
    const sb = supabaseAdmin();
    const { data: existing, error } = await sb.from('bundles').select(BUNDLE_COLUMNS).eq('id', id).maybeSingle();
    if (error) return json(res, 500, { error: 'Could not load bundle' });
    if (!existing) return json(res, 404, { error: 'Bundle not found' });

    const merged = {
      name: Object.prototype.hasOwnProperty.call(updates, 'name') ? updates.name : existing.name,
      items: Object.prototype.hasOwnProperty.call(updates, 'items') ? updates.items : existing.items,
      bundlePrice: Object.prototype.hasOwnProperty.call(updates, 'bundlePrice') ? updates.bundlePrice : existing.bundlePrice,
      active: Object.prototype.hasOwnProperty.call(updates, 'active') ? updates.active : existing.active,
      startDate: Object.prototype.hasOwnProperty.call(updates, 'startDate') ? updates.startDate : existing.startDate,
      endDate: Object.prototype.hasOwnProperty.call(updates, 'endDate') ? updates.endDate : existing.endDate,
    };
    const normalized = validateBundlePayload(merged);
    if (!normalized) return json(res, 422, { error: 'Invalid bundle data' });

    const write = {
      name: normalized.name,
      items: normalized.items,
      bundlePrice: normalized.bundlePrice,
      active: normalized.active,
      startDate: normalized.startDate,
      endDate: normalized.endDate,
    };

    const { error: updErr } = await sb.from('bundles').update(write).eq('id', id);
    if (updErr) throw updErr;
    const { data: fresh } = await sb.from('bundles').select(BUNDLE_COLUMNS).eq('id', id).maybeSingle();
    return json(res, 200, { success: true, bundle: normalizeBundleRow(fresh) || fresh });
  } catch (err) {
    logBundleError('Bundle update failed:', err);
    return json(res, 500, { error: 'Could not update bundle' });
  }
}

async function deleteBundle(req, res) {
  const session = await requirePerm(req, res, 'discounts.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body = {};
  try { body = await readBody(req, 8 * 1024); } catch (e) { /* tolerated */ }
  const id = getId(req, body);
  if (!id) return json(res, 400, { error: 'Bundle id is required' });

  try {
    const sb = supabaseAdmin();
    const { error } = await sb.from('bundles').delete().eq('id', id);
    if (error) throw error;
    return json(res, 200, { success: true });
  } catch (err) {
    logBundleError('Bundle delete failed:', err);
    return json(res, 500, { error: 'Could not delete bundle' });
  }
}

module.exports = async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method === 'GET') return listBundles(req, res);
  if (req.method === 'POST') return createBundle(req, res);
  if (req.method === 'PATCH') return updateBundle(req, res);
  if (req.method === 'DELETE') return deleteBundle(req, res);
  return json(res, 405, { error: 'Method not allowed' });
};
