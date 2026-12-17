/**
 * Client-side bundle offer helpers (DISPLAY ONLY).
 *
 * The server (api/orders.js + api/_lib.js computeBundlePricing) is the source
 * of truth for money. These helpers mirror the same logic so the cart/product
 * pages can show the automatic bundle discount before checkout.
 */

import { effectivePrice } from './pricing.js';

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function normalizeBundleItems(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  const seen = new Set();
  for (const entry of raw) {
    // Fail closed exactly like the server: one malformed or repeated entry
    // invalidates the whole offer, so the preview never shows savings the
    // checkout cannot honour.
    const productId = Number(entry && entry.productId);
    const qty = Number(entry && entry.qty);
    if (!Number.isInteger(productId) || productId < 1 || productId > Number.MAX_SAFE_INTEGER) return [];
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) return [];
    const key = String(productId);
    if (seen.has(key)) return [];
    seen.add(key);
    items.push({ productId, qty });
  }
  if (items.length < 2 || items.length > 10) return [];
  return items;
}

export function bundleIsActive(row, todayStr) {
  if (!row || row.active === false) return false;
  const start = row.startDate ? String(row.startDate).slice(0, 10) : '';
  const end = row.endDate ? String(row.endDate).slice(0, 10) : '';
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(start) && start > todayStr) return false;
  if (end && /^\d{4}-\d{2}-\d{2}$/.test(end) && end < todayStr) return false;
  const price = toNum(row.bundlePrice);
  if (!(price > 0)) return false;
  return normalizeBundleItems(row.items).length >= 2;
}

function todayCairo() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * @param {Array<{productId:number, qty:number, unitPrice:number}>} lines
 * @param {Array} bundles
 */
export function computeBundlePricing(lines, bundles) {
  const safeLines = Array.isArray(lines) ? lines.map((l) => ({
    productId: Number(l && l.productId),
    qty: Math.max(0, Math.floor(toNum(l && l.qty))),
    unitPrice: toNum(l && l.unitPrice),
  })) : [];
  const result = { bundleDiscount: 0, applications: [] };
  if (!safeLines.length || !Array.isArray(bundles) || !bundles.length) return result;

  // Mirrors api/_lib.js: one slot per sellable unit, in cart line order.
  const available = new Map();
  for (const line of safeLines) {
    if (!Number.isFinite(line.productId) || line.qty <= 0 || line.unitPrice < 0) continue;
    const slots = available.get(line.productId) || [];
    for (let i = 0; i < line.qty; i += 1) slots.push({ unitPrice: line.unitPrice });
    available.set(line.productId, slots);
  }

  const today = todayCairo();
  const candidates = [];
  for (const raw of bundles) {
    if (!bundleIsActive(raw, today)) continue;
    const items = normalizeBundleItems(raw.items);
    let sets = Infinity;
    for (const item of items) {
      const slots = available.get(item.productId) || [];
      sets = Math.min(sets, Math.floor(slots.length / item.qty));
    }
    if (!Number.isFinite(sets) || sets <= 0) continue;
    const estimate = items.reduce((sum, item) => {
      const slots = available.get(item.productId) || [];
      return sum + slots.slice(0, item.qty).reduce((s, u) => s + u.unitPrice, 0);
    }, 0);
    const savingPerSet = Math.round((estimate - toNum(raw.bundlePrice)) * 100) / 100;
    if (savingPerSet <= 0) continue;
    candidates.push({ bundle: raw, items, savingPerSet });
  }
  candidates.sort((a, b) => (b.savingPerSet - a.savingPerSet) ||
    (Number(a.bundle.id) - Number(b.bundle.id)) ||
    String(a.bundle.id).localeCompare(String(b.bundle.id)));

  for (const candidate of candidates) {
    let sets = Infinity;
    for (const item of candidate.items) {
      const slots = available.get(item.productId) || [];
      sets = Math.min(sets, Math.floor(slots.length / item.qty));
    }
    if (!Number.isFinite(sets) || sets <= 0) continue;

    // Peek first: an unprofitable bundle must not consume slots needed by a
    // cheaper candidate. Only commit once the exact saving is positive.
    const take = [];
    for (const item of candidate.items) {
      const slots = available.get(item.productId) || [];
      take.push(...slots.slice(0, item.qty * sets));
    }
    const normalPrice = take.reduce((sum, u) => sum + u.unitPrice, 0);
    const bundleTotal = Math.round(toNum(candidate.bundle.bundlePrice) * sets * 100) / 100;
    const saving = Math.round((normalPrice - bundleTotal) * 100) / 100;
    if (saving <= 0) continue;

    for (const item of candidate.items) {
      const slots = available.get(item.productId) || [];
      available.set(item.productId, slots.slice(item.qty * sets));
    }
    result.bundleDiscount = Math.round((result.bundleDiscount + saving) * 100) / 100;
    result.applications.push({
      bundleId: candidate.bundle.id,
      name: candidate.bundle.name || 'Bundle offer',
      bundlePrice: toNum(candidate.bundle.bundlePrice),
      sets,
      normalPrice: Math.round(normalPrice * 100) / 100,
      saving,
      items: candidate.items,
    });
  }

  return result;
}

export function bundleSavingsForCart(cart, bundles) {
  const lines = (Array.isArray(cart) ? cart : []).map((item) => ({
    productId: item?.product?.id ?? item?.productId,
    qty: item?.qty ?? 0,
    unitPrice: toNum(item?.product ? (item.product.salePrice > 0 && item.product.salePrice < item.product.price ? item.product.salePrice : item.product.price) : item?.unitPrice),
  }));
  return computeBundlePricing(lines, bundles);
}

/**
 * Pick one display-only offer for a product page. Every product in the bundle
 * must resolve in the current catalogue and the offer must actually be cheaper;
 * otherwise no card is shown. The checkout still recomputes the same saving
 * from database prices, so this preview never becomes a pricing authority.
 */
export function bundleOfferForProduct(product, products, bundles) {
  if (!product) return null;
  const catalogue = Array.isArray(products) ? products : [];
  let best = null;
  for (const bundle of (Array.isArray(bundles) ? bundles : [])) {
    const items = normalizeBundleItems(bundle.items);
    if (items.length < 2 || !items.some((i) => String(i.productId) === String(product.id))) continue;
    const resolved = items.map((item) => {
      const match = String(item.productId) === String(product.id)
        ? product
        : catalogue.find((candidate) => String(candidate.id) === String(item.productId));
      if (!match) return null;
      return { ...item, product: match, unitPrice: effectivePrice(match) };
    });
    if (resolved.some((item) => !item)) continue;
    const priced = computeBundlePricing(
      resolved.map(({ productId, qty, unitPrice }) => ({ productId, qty, unitPrice })),
      [bundle]
    );
    const application = priced.applications[0];
    if (!application || !(application.saving > 0)) continue;
    const offer = {
      bundle,
      items: resolved,
      normalPrice: application.normalPrice,
      bundlePrice: application.bundlePrice,
      saving: application.saving,
      sets: application.sets,
    };
    if (!best || offer.saving > best.saving ||
        (offer.saving === best.saving && Number(bundle.id) < Number(best.bundle.id))) {
      best = offer;
    }
  }
  return best;
}

/**
 * Read the bundle benefit stored on a placed order. The saved `subtotal` is
 * already bundle-adjusted and `discount` is coupon-only, so receipts and the
 * admin trace reconstruct the original amount from the per-line metadata that
 * api/orders.js persists — never from live catalogue prices.
 */
export function orderBundleSummary(order) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  let saving = 0;
  const names = [];
  for (const item of items) {
    const value = toNum(item && item.bundleDiscount);
    if (value > 0) saving = Math.round((saving + value) * 100) / 100;
    if (Array.isArray(item && item.bundleNames)) {
      for (const raw of item.bundleNames) {
        const name = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 60);
        if (name && !names.includes(name)) names.push(name);
      }
    }
  }
  const subtotal = toNum(order && order.subtotal);
  return {
    saving,
    names,
    originalSubtotal: Math.round((subtotal + saving) * 100) / 100,
  };
}
