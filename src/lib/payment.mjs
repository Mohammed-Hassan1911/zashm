// ─── ZASHM ADVANCE PAYMENT RULE ──────────────────────────────────────────────
// The order is prepared only after an advance payment arrives:
//
//   * shipping is charged (65 / 100 EGP) → the advance is that shipping fee;
//   * shipping is free (subtotal >= 2,500 EGP) → the advance is a 100 EGP
//     confirmation deposit, deducted from the order total, so the largest
//     orders are not the only ones with no commitment.
//
// The advance is never added on top of the total: `dueNow + dueOnDelivery`
// always equals the order total. MUST stay in sync with advancePaymentSplit()
// in api/_lib.js, which builds the Telegram/WhatsApp confirmation message.
import { FREE_SHIPPING_THRESHOLD, getShippingCost } from './egyptCities.js';

/** Cash-in line for the advance payment (Vodafone Cash / InstaPay). */
export const ADVANCE_PAYMENT_NUMBER = '01013380313';
export const ADVANCE_PAYMENT_METHODS = 'Vodafone Cash / InstaPay';

/** Confirmation deposit once shipping is free, deducted from the total. */
export const CONFIRMATION_DEPOSIT = 100;

/**
 * The shipping fee an order actually carries.
 *
 * An explicit `shippingCost` wins. Otherwise the stored totals are
 * authoritative (`total = subtotal + shipping - discount`), which is what keeps
 * an order created before free shipping from being described as free while its
 * stored total still includes the fee. Only an order without usable totals
 * falls back to the city table.
 */
function resolveShippingCost({ city, subtotal, total, discount, shippingCost } = {}) {
  const cityText = typeof city === 'string' ? city.trim() : '';
  const sub = Number(subtotal);
  const value = Number(total);
  const off = Number(discount) || 0;
  if (shippingCost != null && Number.isFinite(Number(shippingCost))) {
    return Math.max(0, Number(shippingCost));
  }
  if (Number.isFinite(value) && value > 0 && Number.isFinite(sub) && sub >= 0) {
    return Math.max(0, Math.round(value - sub + off));
  }
  return getShippingCost(cityText, Number.isFinite(sub) ? sub : 0);
}

/**
 * Split an order into "pay now to confirm" and "cash on delivery".
 * Returns kind 'none' with two zeros when there is nothing to ask for.
 */
export function advancePaymentSplit({ city, subtotal, total, discount, shippingCost } = {}) {
  const cityText = typeof city === 'string' ? city.trim() : '';
  const sub = Number(subtotal);
  const orderTotal = Number.isFinite(Number(total)) && Number(total) > 0 ? Number(total) : 0;
  const shipping = resolveShippingCost({ city: cityText, subtotal: sub, total, discount, shippingCost });
  const freeShipping = Boolean(cityText) && Number.isFinite(sub) && sub >= FREE_SHIPPING_THRESHOLD;

  let kind = 'none';
  let dueNow = 0;
  // A city is required before any money is requested: without an address the
  // order cannot be verified or shipped, so the customer is never asked to pay.
  if (orderTotal > 0 && Boolean(cityText) && shipping > 0) {
    kind = 'shipping';
    dueNow = shipping;
  } else if (orderTotal > 0 && freeShipping) {
    kind = 'deposit';
    dueNow = CONFIRMATION_DEPOSIT;
  }

  // Keep the invariant exact for a fractional total: the UI prints the stored
  // total as-is, so rounding here would leave a <1 EGP visible mismatch.
  dueNow = Math.max(0, Math.min(Math.round(dueNow), orderTotal));
  return {
    kind,
    dueNow,
    dueOnDelivery: Math.max(0, orderTotal - dueNow),
    shipping,
    freeShipping,
    total: orderTotal,
  };
}
