'use strict';

const {
  json,
  safeLogError,
  applyCors,
  handleOptions,
  readBody,
  clientIp,
  rateLimitShared,
  tooMany,
  requirePerm,
  supabaseAdmin,
  isHttpsUrl,
  validateProductPayload,
  removeReviewPhoto,
  isMissingColumnError,
  pathsFromProductImageFields,
  cleanupUnreferencedProductImages,
  parseListPagination,
  paginationMeta,
} = require('../_lib');

// Columns proven to exist (insert path). `label`/`tags`/`active` are sent when
// provided but stripped and retried if the column turns out to be missing.
const OPTIONAL_COLUMNS = ['label', 'tags', 'active'];

function isUnknownColumn(error) {
  const msg = String((error && error.message) || '').toLowerCase();
  return (
    msg.includes('does not exist') ||
    msg.includes('could not find') ||
    msg.includes('unknown column') ||
    (error && error.code === 'PGRST204')
  );
}

// True only when the missing column is the one we asked about, so a degraded
// schema never produces a misleading warning (e.g. blaming `sizeRanges` when
// `tags` was the absent column).
function isMissingColumn(error, column) {
  return isUnknownColumn(error) && String((error && error.message) || '').toLowerCase().includes(String(column).toLowerCase());
}

async function insertProduct(sb, row) {
  const dropped = [];
  let { data, error } = await sb.from('products').insert([row]).select().single();

  // Columns that ship with their own migration. Until the migration is applied
  // the product must still save; the response reports each loss.
  for (const column of ['sizeRanges', 'quantityOffers']) {
    if (!error || dropped.includes(column) || !isMissingColumn(error, column)) continue;
    delete row[column];
    dropped.push(column);
    ({ data, error } = await sb.from('products').insert([row]).select().single());
  }

  if (error && isUnknownColumn(error)) {
    const stripped = { ...row };
    // Never re-introduce a column a previous retry already proved missing.
    if (dropped.includes('sizeRanges')) delete stripped.sizeRanges;
    if (dropped.includes('quantityOffers')) delete stripped.quantityOffers;
    for (const col of OPTIONAL_COLUMNS) delete stripped[col];
    ({ data, error } = await sb.from('products').insert([stripped]).select().single());
  }
  if (error) throw error;
  return { data, dropped };
}

function generateProductId() {
  return Number(`${Date.now()}${Math.floor(100 + Math.random() * 900)}`);
}

function buildInsertRow(p, id) {
  return {
    id,
    name: p.name,
    category: p.category,
    price: Number(p.price),
    salePrice: p.salePrice === null || p.salePrice === undefined ? null : Number(p.salePrice),
    description: p.description || '',
    stock: Number(p.stock),
    variantStock: p.variantStock || {},
    sku: p.sku || '',
    label: p.label || '',
    tags: p.tags || null,
    active: p.active === undefined ? true : Boolean(p.active),
    colors: p.colors || [],
    sizes: p.sizes || [],
    images: p.images || [],
    image: p.image || (Array.isArray(p.images) && p.images.length > 0 ? p.images[0] : ''),
    sizeGuide: p.sizeGuide || null,
    sizeRanges: p.sizeRanges || {},
    quantityOffers: Array.isArray(p.quantityOffers) ? p.quantityOffers : [],
  };
}

// ─── POST /api/admin/products — create one product or bulk import ────────────

async function createProducts(req, res) {
  const session = await requirePerm(req, res, 'products.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try {
    body = await readBody(req, 2 * 1024 * 1024);
  } catch (e) {
    return json(res, e.status || 400, { error: e.message });
  }

  const isBulk = body && Array.isArray(body.items);
  const inputs = isBulk ? body.items.slice(0, 500) : [body && body.product ? body.product : body];
  if (!inputs.length || !inputs[0]) return json(res, 400, { error: 'Product data is required' });

  const cleaned = [];
  for (const input of inputs) {
    // `images[]` is filtered by validateProductPayload, but the single `image`
    // field used by the form and by CSV imports bypassed it and was written
    // verbatim. A plain http:// URL or a data: tracking pixel would then be
    // rendered as the storefront's public hero image. Reject the whole row.
    if (input && input.image !== undefined && input.image !== null && input.image !== '') {
      if (!isHttpsUrl(String(input.image).trim())) {
        return json(res, 422, { error: 'Image URL must use HTTPS' });
      }
    }
    const p = validateProductPayload(input || {});
    if (!p) return json(res, 422, { error: 'Invalid product data' });
    // import rows and form rows may carry tags (not part of the core validator)
    p.tags = input && input.tags ? String(input.tags).replace(/[<>]/g, '').slice(0, 300) : null;
    cleaned.push({ input, p });
  }

  try {
    const sb = supabaseAdmin();
    const created = [];
    const warnings = {};
    for (const { input, p } of cleaned) {
      const id = input && Number.isFinite(Number(input.id)) && String(input.id).trim() !== ''
        ? Number(input.id)
        : generateProductId();
      const row = buildInsertRow(p, id);
      // Already checked above; keep the HTTPS-only value bounded.
      if (input && input.image && !row.image) row.image = String(input.image).trim().slice(0, 2000);
      const { data, dropped } = await insertProduct(sb, row);
      if (dropped.includes('sizeRanges')) warnings.sizeRanges = 'column-missing';
      if (dropped.includes('quantityOffers')) warnings.quantityOffers = 'column-missing';
      created.push({
        ...data,
        reservedStock: 0,
        rating: 0,
        reviews: 0,
        active: data.active ?? true,
        createdAt: data.created_at || new Date().toISOString(),
        updatedAt: data.updated_at || new Date().toISOString(),
      });
    }

    if (isBulk) return json(res, 200, { success: true, count: created.length, products: created, warnings });
    return json(res, 200, { success: true, product: created[0], warnings });
  } catch (err) {
    safeLogError('Product create failed', err);
    const status = err && err.status ? err.status : 500;
    // Never echo raw database errors (they can reveal column/table internals).
    return json(res, status, { error: 'Could not save product' });
  }
}

// ─── PATCH /api/admin/products — partial update ──────────────────────────────

async function updateProduct(req, res) {
  const session = await requirePerm(req, res, 'products.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try {
    body = await readBody(req, 512 * 1024);
  } catch (e) {
    return json(res, e.status || 400, { error: e.message });
  }

  const id = body && body.id !== undefined ? body.id : (req.query && req.query.id);
  const updates = (body && body.updates) || {};
  if (id === undefined || id === null || id === '') return json(res, 400, { error: 'Product id is required' });
  // Same HTTPS-only rule as the create/import path. `image` is a public
  // storefront field: http:// URLs and data: pixels must never be persisted.
  if (Object.prototype.hasOwnProperty.call(updates, 'image')) {
    const imageUrl = String(updates.image == null ? '' : updates.image).trim();
    if (imageUrl && !isHttpsUrl(imageUrl)) {
      return json(res, 422, { error: 'Image URL must use HTTPS' });
    }
  }

  try {
    const sb = supabaseAdmin();
    const { data: existing, error } = await sb.from('products').select('*').eq('id', id).maybeSingle();
    if (error) return json(res, 500, { error: 'Could not load product' });
    if (!existing) return json(res, 404, { error: 'Product not found' });

    const merged = { ...existing, ...updates };
    const normalized = validateProductPayload(merged);
    if (!normalized) return json(res, 422, { error: 'Invalid product data' });
    normalized.tags = updates.tags !== undefined ? String(updates.tags || '').replace(/[<>]/g, '').slice(0, 300) : existing.tags;

    // Only write fields the client actually sent (mirrors previous behaviour).
    const allowedKeys = [
      'name', 'category', 'price', 'salePrice', 'description', 'stock', 'variantStock',
      'sku', 'colors', 'sizes', 'images', 'image', 'sizeGuide', 'sizeRanges',
      'quantityOffers', 'label', 'tags', 'active',
    ];
    const write = {};
    for (const key of allowedKeys) {
      if (Object.prototype.hasOwnProperty.call(updates, key) && normalized[key] !== undefined) {
        write[key] = normalized[key];
      }
    }
    if (updates.images !== undefined && updates.image === undefined) {
      write.image = Array.isArray(normalized.images) ? (normalized.images[0] || '') : '';
    } else if (Object.prototype.hasOwnProperty.call(updates, 'image')) {
      // `validateProductPayload` normalises `images[]` but not the single
      // `image` column; persist the already-validated value here.
      write.image = String(updates.image == null ? '' : updates.image).trim();
    } else if (updates.images && updates.images.length) {
      write.image = Array.isArray(normalized.images) ? (normalized.images[0] || '') : '';
    }
    if (Object.keys(write).length === 0) return json(res, 400, { error: 'Nothing to update' });

    let { error: updErr } = await sb.from('products').update(write).eq('id', id);
    const warnings = {};
    // Columns that ship with their own migration. Until the migration is applied
    // the rest of the edit must still save, and the client is told.
    for (const column of ['sizeRanges', 'quantityOffers']) {
      if (!updErr || !Object.prototype.hasOwnProperty.call(write, column) || !isMissingColumn(updErr, column)) continue;
      delete write[column];
      warnings[column] = 'column-missing';
      if (Object.keys(write).length > 0) {
        ({ error: updErr } = await sb.from('products').update(write).eq('id', id));
      } else {
        updErr = null;
      }
    }
    if (updErr && isUnknownColumn(updErr)) {
      // `active` (and similar) may not exist as a column in older schemas.
      delete write.active;
      ({ error: updErr } = await sb.from('products').update(write).eq('id', id));
    }
    if (updErr) throw updErr;

    const { data: fresh, error: freshError } = await sb.from('products').select('*').eq('id', id).maybeSingle();
    if (freshError || !fresh) throw freshError || new Error('Could not verify updated product');

    const previousPaths = new Set(pathsFromProductImageFields(existing));
    const currentPaths = new Set(pathsFromProductImageFields(fresh));
    const removedPaths = [...previousPaths].filter((path) => !currentPaths.has(path));
    let cleanup = { removed: [], failed: [], shared: [] };
    try {
      cleanup = await cleanupUnreferencedProductImages(sb, removedPaths);
    } catch (cleanupError) {
      safeLogError('Product image reference check failed; files were kept', cleanupError);
      cleanup = {
        removed: [],
        failed: removedPaths,
        shared: [],
        error: 'Could not verify image references; files were kept.',
      };
    }
    for (const failed of cleanup.failed) {
      console.error(`Product image cleanup failed after retries — ${failed}`);
    }
    return json(res, 200, { success: true, product: fresh, cleanup, warnings });
  } catch (err) {
    safeLogError('Product update failed', err);
    const status = err && err.status ? err.status : 500;
    return json(res, status, { error: 'Could not update product' });
  }
}

// ─── GET /api/admin/products — full admin rows (service role) ────────────────
//
// The storefront reads the public `products_public` view, which deliberately
// hides inactive rows and internal columns such as `tags`. The admin panel must
// never use that view: doing so hid deactivated products and wiped `tags` on
// every save (H-01 / F-01). This endpoint is the admin source of truth and is
// protected by `products.read`; it returns complete rows with the service role
// and never echoes raw database errors.
async function listProducts(req, res) {
  const session = await requirePerm(req, res, 'products.read');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminread:${ip}`, 120, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  // Optional paging. No params → the full snapshot used by the dashboard and
  // store admin state. With params → one bounded page plus its total.
  const paging = parseListPagination(req.query, 16);

  try {
    const sb = supabaseAdmin();
    let page = 1;
    let pageSize = 16;
    let total = 0;
    if (paging) {
      const { count, error: countError } = await sb
        .from('products')
        .select('id', { count: 'exact', head: true });
      if (countError) throw countError;
      total = Number(count) || 0;
      const meta = paginationMeta(paging.page, paging.pageSize, total);
      page = meta.page;
      pageSize = meta.pageSize;
    }

    let query = sb
      .from('products')
      .select('*')
      .order('id', { ascending: false });
    if (paging) {
      const offset = (page - 1) * pageSize;
      query = query.range(offset, offset + pageSize - 1);
    }
    const { data, error } = await query;
    if (error) throw error;

    const products = (Array.isArray(data) ? data : []).map((p) => ({
      ...p,
      tags: p.tags || '',
      active: p.active === undefined || p.active === null ? true : Boolean(p.active),
    }));

    const body = { success: true, count: paging ? total : products.length, products };
    if (paging) body.pagination = paginationMeta(page, pageSize, total);
    return json(res, 200, body);
  } catch (err) {
    safeLogError('Product list failed', err);
    return json(res, 500, { error: 'Could not load products' });
  }
}

// ─── DELETE /api/admin/products — single (with storage cleanup) or bulk ──────

// Deletes product rows and cleans up their storage files with these rules:
//  1. Rows are deleted FIRST (the operation's source of truth). If the row
//     delete fails nothing in Storage is touched, so a product never loses its
//     images while still existing.
//  2. Storage paths are extracted only from the product's own URL fields and
//     must pass the trusted-host + `products` bucket check. External images
//     (Unsplash/Cloudinary/custom hosts) are never guessed or removed.
//  3. A file still referenced by another remaining product is never removed.
//  4. Every `remove()` result is inspected explicitly; failures are retried a
//     limited number of times, logged safely (paths only, no secrets) and
//     reported back to the client so the UI never claims full success falsely.
function deleteProductRows(sb, ids, rows) {
  const candidates = [...new Set(rows.flatMap((r) => pathsFromProductImageFields(r)))];
  const cleanup = { removed: [], failed: [], shared: [], reviewPhotosRemoved: [], reviewPhotosFailed: [] };

  const run = async () => {
    // Product deletion cascades its reviews. Capture their optional photo paths
    // first so the corresponding Storage objects can be removed after the row
    // delete succeeds. If the table/column is absent, this is an older schema
    // with no review photos; any other read error must stop before deletion.
    let reviewPhotoPaths = [];
    const { data: reviewRows, error: reviewError } = await sb
      .from('product_reviews')
      .select('photoPath')
      .in('productId', ids);
    if (reviewError) {
      const message = String(reviewError.message || '').toLowerCase();
      const missingReviews = reviewError.code === '42P01'
        || reviewError.code === 'PGRST205'
        || /relation .*product_reviews.* does not exist|could not find the table .*product_reviews/i.test(message);
      if (!missingReviews && !isMissingColumnError(reviewError, 'photoPath')) throw reviewError;
    } else {
      reviewPhotoPaths = [...new Set((reviewRows || []).map((review) => review.photoPath).filter(Boolean))];
    }

    const { error } = await sb.from('products').delete().in('id', ids);
    if (error) throw error;

    if (candidates.length > 0) {
      try {
        const result = await cleanupUnreferencedProductImages(sb, candidates);
        cleanup.removed = result.removed;
        cleanup.failed = result.failed;
        cleanup.shared = result.shared;
      } catch (cleanupError) {
        safeLogError('Product image reference check failed after product deletion; files were kept', cleanupError);
        cleanup.failed = candidates;
        cleanup.error = 'Could not verify image references; files were kept.';
      }
      for (const failed of cleanup.failed) {
        console.error(`Product delete: file still present after retries — ${failed}`);
      }
    }

    for (const path of reviewPhotoPaths) {
      try {
        if (await removeReviewPhoto(sb, path)) cleanup.reviewPhotosRemoved.push(path);
        else cleanup.reviewPhotosFailed.push(path);
      } catch (cleanupError) {
        cleanup.reviewPhotosFailed.push(path);
        safeLogError('Product review photo cleanup failed after product deletion', cleanupError);
      }
    }
    for (const failed of cleanup.reviewPhotosFailed) {
      console.error(`Product delete: review photo still present after retries — ${failed}`);
    }
    return cleanup;
  };

  return run();
}

async function deleteProducts(req, res) {
  const session = await requirePerm(req, res, 'products.write');
  if (!session) return;

  const ip = clientIp(req);
  const check = await rateLimitShared(`adminwrite:${ip}`, 60, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body = {};
  try {
    body = await readBody(req, 256 * 1024);
  } catch (e) {
    /* GET-style delete without body is tolerated below */
  }

  const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 500) : null;
  const id = ids
    ? ''
    : (body.id !== undefined && body.id !== null ? String(body.id) : String((req.query && req.query.id) || ''));

  try {
    const sb = supabaseAdmin();

    if (ids && ids.length) {
      const { data: rows, error: rowsErr } = await sb
        .from('products')
        .select('id, images, image, sizeGuide')
        .in('id', ids);
      if (rowsErr) throw rowsErr;
      if (!rows || rows.length === 0) {
        return json(res, 200, { success: true, deleted: 0, cleanup: { removed: [], failed: [], shared: [] } });
      }
      const cleanup = await deleteProductRows(sb, ids, rows);
      return json(res, 200, { success: true, deleted: rows.length, cleanup });
    }

    if (!id) return json(res, 400, { error: 'Product id is required' });

    const { data: product, error } = await sb.from('products').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!product) {
      // already gone — treat as done, nothing to clean
      return json(res, 200, { success: true, found: false, deleted: 0, cleanup: { removed: [], failed: [], shared: [] } });
    }

    const cleanup = await deleteProductRows(sb, [id], [product]);
    return json(res, 200, { success: true, found: true, deleted: 1, cleanup });
  } catch (err) {
    safeLogError('Product delete failed', err);
    return json(res, 500, { error: 'Could not delete product' });
  }
}

module.exports = async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method === 'POST') return createProducts(req, res);
  if (req.method === 'GET') return listProducts(req, res);
  if (req.method === 'PATCH') return updateProduct(req, res);
  if (req.method === 'DELETE') return deleteProducts(req, res);
  return json(res, 405, { error: 'Method not allowed' });
};

// Export the deletion engine so the storage-cleanup behaviour can be verified
// directly against real Supabase without going through the HTTP layer.
module.exports.deleteProductRows = deleteProductRows;
module.exports.listProducts = listProducts;
