// Quantity offers ("buy more, save more") — the single storefront rule for
// tiered product pricing. The server mirrors this file exactly in
// api/_quantity-offers.js; scripts/test-quantity-offers.mjs compares the two.
//
// Shape stored on products."quantityOffers":
//   [{ "minQty": 2, "percent": 10, "label": "Most popular", "perks": ["Free shipping"] }]
//
// Rules:
//   * 2..50 pieces per tier, 1..90% off, at most 4 tiers, unique minQty.
//   * The discount applies to EVERY matching unit (not to one extra unit).
//   * Tiers are compared against the total quantity of that product across
//     cart lines/sizes/colours, so mixing a size still reaches the tier.
//   * The tier is applied on top of the effective sale price, never the
//     regular price, and both sides round to piasters identically.
import { effectivePrice } from './pricing.js';

export const MAX_QUANTITY_OFFERS = 4;
export const MIN_OFFER_QTY = 2;
export const MAX_OFFER_QTY = 50;
export const MAX_OFFER_PERCENT = 90;
const MAX_PERKS = 4;
const MAX_PERK_LENGTH = 80;
const MAX_LABEL_LENGTH = 30;

export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function cleanText(value, maxLength) {
  return String(value ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function cleanPerks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const value of raw.slice(0, MAX_PERKS)) {
    const perk = cleanText(value, MAX_PERK_LENGTH);
    if (perk && !out.includes(perk)) out.push(perk);
  }
  return out;
}

function parseTier(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const minQty = Number(entry.minQty);
  const percent = Number(entry.percent);
  if (!Number.isInteger(minQty) || minQty < MIN_OFFER_QTY || minQty > MAX_OFFER_QTY) return null;
  if (!Number.isFinite(percent) || percent < 1 || percent > MAX_OFFER_PERCENT) return null;
  return {
    minQty,
    // One decimal is enough for a price break; 12.5% stays 12.5.
    percent: Math.round(percent * 10) / 10,
    label: cleanText(entry.label, MAX_LABEL_LENGTH),
    perks: cleanPerks(entry.perks),
  };
}

// Tolerant read used for rendering/stored rows: bad entries are dropped, so a
// manually edited database row can never crash the storefront or invent a
// discount. Writes use validateQuantityOffers() below.
export function sanitizeQuantityOffers(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const offers = [];
  for (const entry of raw.slice(0, MAX_QUANTITY_OFFERS)) {
    const tier = parseTier(entry);
    if (!tier || seen.has(tier.minQty)) continue;
    seen.add(tier.minQty);
    offers.push(tier);
  }
  return offers.sort((a, b) => a.minQty - b.minQty);
}

// Strict write validation. Returns { ok, offers, error } so the admin form and
// the API reject a typo instead of silently clamping the owner's offer.
export function validateQuantityOffers(raw) {
  if (raw === undefined || raw === null) return { ok: true, offers: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'Quantity offers must be a list.' };
  if (raw.length > MAX_QUANTITY_OFFERS) {
    return { ok: false, error: `Use at most ${MAX_QUANTITY_OFFERS} quantity offers.` };
  }
  const seen = new Set();
  const offers = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `Offer ${i + 1} is not valid.` };
    }
    const minQty = Number(entry.minQty);
    const percent = Number(entry.percent);
    if (!Number.isInteger(minQty) || minQty < MIN_OFFER_QTY || minQty > MAX_OFFER_QTY) {
      return { ok: false, error: `Offer ${i + 1}: quantity must be a whole number from ${MIN_OFFER_QTY} to ${MAX_OFFER_QTY}.` };
    }
    if (seen.has(minQty)) {
      return { ok: false, error: `Offer ${i + 1}: quantity ${minQty} is already used by another tier.` };
    }
    if (!Number.isFinite(percent) || percent < 1 || percent > MAX_OFFER_PERCENT) {
      return { ok: false, error: `Offer ${i + 1}: discount must be between 1% and ${MAX_OFFER_PERCENT}%.` };
    }
    if (entry.perks !== undefined && entry.perks !== null && !Array.isArray(entry.perks)) {
      return { ok: false, error: `Offer ${i + 1}: perks must be a list.` };
    }
    seen.add(minQty);
    offers.push({
      minQty,
      percent: Math.round(percent * 10) / 10,
      label: cleanText(entry.label, MAX_LABEL_LENGTH),
      perks: cleanPerks(entry.perks),
    });
  }
  return { ok: true, offers: offers.sort((a, b) => a.minQty - b.minQty) };
}

// The best (highest) tier reached by this quantity.
export function offerForQuantity(product, qty) {
  const offers = sanitizeQuantityOffers(product?.quantityOffers);
  if (!offers.length) return null;
  const amount = Math.max(0, Math.floor(Number(qty) || 0));
  let match = null;
  for (const offer of offers) {
    if (amount >= offer.minQty) match = offer;
  }
  return match;
}

// Unit price after the matching quantity offer. `qty` is the total quantity of
// the product in the cart (across variants), not only this line.
export function unitPriceForQuantity(product, qty) {
  const base = effectivePrice(product);
  const offer = offerForQuantity(product, qty);
  if (!offer) return roundMoney(base);
  return roundMoney((base * (100 - offer.percent)) / 100);
}

export function quantityOfferBreakdown(product, qty) {
  const amount = Math.max(0, Math.floor(Number(qty) || 0));
  const baseUnitPrice = roundMoney(effectivePrice(product));
  const tier = offerForQuantity(product, amount);
  const unitPrice = tier
    ? roundMoney((baseUnitPrice * (100 - tier.percent)) / 100)
    : baseUnitPrice;
  const baseTotal = roundMoney(baseUnitPrice * amount);
  const total = roundMoney(unitPrice * amount);
  return {
    qty: amount,
    tier,
    percent: tier ? tier.percent : 0,
    baseUnitPrice,
    unitPrice,
    baseTotal,
    total,
    savings: roundMoney(baseTotal - total),
  };
}

// Group by product so 1 × M + 1 × L reaches the 2-piece tier. Returns a map by
// cart line key plus the three figures the bag needs (before/after/saved).
export function cartOfferPricing(cart) {
  const list = Array.isArray(cart) ? cart : [];
  const qtyByProduct = new Map();
  for (const item of list) {
    const id = item?.product?.id;
    if (id === undefined || id === null) continue;
    const qty = Math.max(0, Math.floor(Number(item?.qty) || 0));
    qtyByProduct.set(id, (qtyByProduct.get(id) || 0) + qty);
  }

  const byKey = new Map();
  let baseSubtotal = 0;
  let subtotal = 0;
  list.forEach((item, index) => {
    const id = item?.product?.id;
    const qty = Math.max(0, Math.floor(Number(item?.qty) || 0));
    const groupQty = id === undefined || id === null ? qty : (qtyByProduct.get(id) ?? qty);
    const info = quantityOfferBreakdown(item?.product, groupQty);
    const lineTotal = roundMoney(info.unitPrice * qty);
    const baseLineTotal = roundMoney(info.baseUnitPrice * qty);
    const line = {
      ...info,
      qty,
      lineTotal,
      baseLineTotal,
      savings: roundMoney(baseLineTotal - lineTotal),
    };
    byKey.set(item?.key ?? `line-${index}`, line);
    subtotal = roundMoney(subtotal + lineTotal);
    baseSubtotal = roundMoney(baseSubtotal + baseLineTotal);
  });

  return {
    byKey,
    subtotal,
    baseSubtotal,
    savings: roundMoney(baseSubtotal - subtotal),
  };
}
