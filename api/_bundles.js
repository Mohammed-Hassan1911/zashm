'use strict';

const {
  json,
  applyCors,
  handleOptions,
  clientIp,
  rateLimitShared,
  tooMany,
  supabaseAdmin,
  cairoDateString,
  bundleIsRedeemable,
  normalizeBundleRow,
} = require('./_lib');

// Public, read-only list of currently active bundle offers for the storefront.
// No secrets, no customer data. Returns only active redeemable bundles.
async function listActiveBundles(req, res) {
  const check = await rateLimitShared(`bundleslist:${clientIp(req)}`, 120, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  res.setHeader('Cache-Control', 'no-store');
  try {
    const sb = supabaseAdmin();
    const { data, error } = await sb
      .from('bundles')
      .select('id,name,items,bundlePrice,active,startDate,endDate')
      .eq('active', true)
      .order('id', { ascending: false });
    if (error) {
      // Table may not exist yet; treat as no bundles (feature not migrated).
      return json(res, 200, { bundles: [] });
    }
    const today = cairoDateString();
    const bundles = (Array.isArray(data) ? data : [])
      .map(normalizeBundleRow)
      .filter((b) => b && bundleIsRedeemable(b, today));
    return json(res, 200, { bundles });
  } catch (err) {
    console.error('Bundle list failed:', (err && err.code) || 'unknown');
    return json(res, 200, { bundles: [] });
  }
}

module.exports = async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method === 'GET') return listActiveBundles(req, res);
  return json(res, 405, { error: 'Method not allowed' });
};
