// CJS mirror of src/lib/quantityOffers.mjs — the server's copy of the tiered
// quantity pricing rule. scripts/test-quantity-offers.mjs imports both files
// and asserts identical behaviour, so a change here must be mirrored there.
//
// The order API never trusts a client price: it groups the requested lines by
// product, looks up the tier for the aggregate quantity, and reprices every
// line from the database row.
'use strict';

const MAX_QUANTITY_OFFERS = 4;
const MIN_OFFER_QTY = 2;
const MAX_OFFER_QTY = 50;
const MAX_OFFER_PERCENT = 90;
const MAX_PERKS = 4;
const MAX_PERK_LENGTH = 80;
const MAX_LABEL_LENGTH = 30;

// Same sale-price rule as src/lib/pricing.js (kept local because this file is
// CommonJS and must stay loadable without the Vite ESM graph).
function regularPrice(product) {
  const price = Number(product && product.price);
  return Number.isFinite(price) && price > 0 ? price : 0;
}

function salePriceOf(product) {
  const price = regularPrice(product);
  const sale = Number(product && product.salePrice);
  return Number.isFinite(sale) && sale > 0 && sale < price ? sale : null;
}

function effectivePrice(product) {
  const sale = salePriceOf(product);
  return sale === null ? regularPrice(product) : sale;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function cleanText(value, maxLength) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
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
    percent: Math.round(percent * 10) / 10,
    label: cleanText(entry.label, MAX_LABEL_LENGTH),
    perks: cleanPerks(entry.perks),
  };
}

function sanitizeQuantityOffers(raw) {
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

function validateQuantityOffers(raw) {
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

function offerForQuantity(product, qty) {
  const offers = sanitizeQuantityOffers(product && product.quantityOffers);
  if (!offers.length) return null;
  const amount = Math.max(0, Math.floor(Number(qty) || 0));
  let match = null;
  for (const offer of offers) {
    if (amount >= offer.minQty) match = offer;
  }
  return match;
}

function unitPriceForQuantity(product, qty) {
  const base = effectivePrice(product);
  const offer = offerForQuantity(product, qty);
  if (!offer) return roundMoney(base);
  return roundMoney((base * (100 - offer.percent)) / 100);
}

function quantityOfferBreakdown(product, qty) {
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

function cartOfferPricing(cart) {
  const list = Array.isArray(cart) ? cart : [];
  const qtyByProduct = new Map();
  for (const item of list) {
    const id = item && item.product ? item.product.id : undefined;
    if (id === undefined || id === null) continue;
    const qty = Math.max(0, Math.floor(Number(item && item.qty) || 0));
    qtyByProduct.set(id, (qtyByProduct.get(id) || 0) + qty);
  }

  const byKey = new Map();
  let baseSubtotal = 0;
  let subtotal = 0;
  list.forEach((item, index) => {
    const id = item && item.product ? item.product.id : undefined;
    const qty = Math.max(0, Math.floor(Number(item && item.qty) || 0));
    const groupQty = id === undefined || id === null ? qty : (qtyByProduct.has(id) ? qtyByProduct.get(id) : qty);
    const info = quantityOfferBreakdown(item && item.product, groupQty);
    const lineTotal = roundMoney(info.unitPrice * qty);
    const baseLineTotal = roundMoney(info.baseUnitPrice * qty);
    const line = Object.assign({}, info, {
      qty,
      lineTotal,
      baseLineTotal,
      savings: roundMoney(baseLineTotal - lineTotal),
    });
    byKey.set((item && item.key) || `line-${index}`, line);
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

module.exports = {
  MAX_QUANTITY_OFFERS,
  MIN_OFFER_QTY,
  MAX_OFFER_QTY,
  MAX_OFFER_PERCENT,
  roundMoney,
  effectivePrice,
  sanitizeQuantityOffers,
  validateQuantityOffers,
  offerForQuantity,
  unitPriceForQuantity,
  quantityOfferBreakdown,
  cartOfferPricing,
};
