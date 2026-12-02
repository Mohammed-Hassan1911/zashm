/**
 * Advance payment before preparation (shipping or confirmation deposit).
 *
 *   node scripts/test-advance-payment.mjs
 *
 * The customer-facing message, the checkout summary, the confirmation invoice
 * and the tracking page must all quote the same two figures:
 *
 *   pay now  +  cash on delivery  =  order total
 *
 * Shipping is collected in advance (65 / 100 EGP). Once shipping is free
 * (subtotal >= 2,500 EGP) a 100 EGP confirmation deposit takes its place and is
 * deducted from the total. This suite proves the server and the storefront
 * agree, that the message names the cash-in line, and that an unrecorded order
 * never asks the customer for money.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(new URL('..', import.meta.url).pathname);
const read = (file) => readFileSync(path.join(root, file), 'utf8');

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}\n       expected ${e}\n       actual   ${a}`);
  }
}
function ok(value, label) { eq(Boolean(value), true, label); }

const lib = require('../api/_lib.js');
const client = await import('../src/lib/payment.mjs');

const THRESHOLD = lib.FREE_SHIPPING_THRESHOLD;
const DEPOSIT = 100;
const NUMBER = '01013380313';

console.log('[1] server constants');
eq(THRESHOLD, 2500, 'free-shipping threshold is 2,500 EGP');
eq(lib.CONFIRMATION_DEPOSIT, DEPOSIT, 'confirmation deposit is 100 EGP');
eq(lib.ADVANCE_PAYMENT_NUMBER, NUMBER, 'advance payment line is the support WhatsApp');

console.log('[2] client rule mirrors the server rule');
eq(client.CONFIRMATION_DEPOSIT, DEPOSIT, 'client deposit matches the server');
eq(client.ADVANCE_PAYMENT_NUMBER, NUMBER, 'client cash-in line matches the server');
const cases = [
  { label: 'Cairo shipping', input: { city: 'Cairo', subtotal: 1200, total: 1265 } },
  { label: 'Aswan shipping', input: { city: 'Aswan', subtotal: 1000, total: 1100 } },
  { label: 'free at the threshold', input: { city: 'Cairo', subtotal: 2500, total: 2500 } },
  { label: 'free above the threshold', input: { city: 'Aswan', subtotal: 3200, total: 3200 } },
  { label: 'legacy fee over the threshold', input: { city: 'Cairo', subtotal: 2500, total: 2565 } },
  { label: 'legacy remote fee with a discount', input: { city: 'Aswan', subtotal: 2500, discount: 200, total: 2400 } },
  { label: 'no city', input: { city: '', subtotal: 2500, total: 2500 } },
  { label: 'no city with a stored fee', input: { city: '', subtotal: 1200, total: 1265, shippingCost: 65 } },
  { label: 'zero total', input: { city: 'Cairo', subtotal: 0, total: 0 } },
  { label: 'stored shipping cost', input: { city: 'Cairo', subtotal: 900, total: 1020, shippingCost: 120 } },
  { label: 'null shipping cost', input: { city: 'Cairo', subtotal: 1200, total: 1265, shippingCost: null } },
  { label: 'non-numeric shipping cost', input: { city: 'Cairo', subtotal: 1200, total: 1265, shippingCost: 'abc' } },
  { label: 'fractional total', input: { city: 'Cairo', subtotal: 499.5, total: 564.5 } },
];
for (const { label, input } of cases) {
  const server = lib.advancePaymentSplit(input);
  const browser = client.advancePaymentSplit(input);
  eq(
    { kind: browser.kind, dueNow: browser.dueNow, dueOnDelivery: browser.dueOnDelivery },
    { kind: server.kind, dueNow: server.dueNow, dueOnDelivery: server.dueOnDelivery },
    `server and browser agree: ${label}`,
  );
  eq(server.dueNow + server.dueOnDelivery, server.total, `split equals the total: ${label}`);
}

console.log('[3] the split never adds money to the order');
{
  const shipping = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 1200, total: 1265 });
  eq(shipping.kind, 'shipping', 'shipping is the advance below the threshold');
  eq(shipping.dueNow, 65, 'Cairo pays 65 up front');
  eq(shipping.dueOnDelivery, 1200, 'the balance is cash on delivery');

  const remote = lib.advancePaymentSplit({ city: 'Aswan', subtotal: 1000, total: 1100 });
  eq(remote.dueNow, 100, 'Aswan pays 100 up front');
  eq(remote.dueOnDelivery, 1000, 'the remote balance is cash on delivery');

  const atThreshold = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 2500, total: 2500 });
  eq(atThreshold.kind, 'deposit', 'free shipping swaps the advance for a deposit');
  eq(atThreshold.dueNow, 100, 'the deposit is 100 EGP');
  eq(atThreshold.dueOnDelivery, 2400, 'the deposit is deducted from the total');

  // Orders created before free shipping shipped (2026-12-01) still carry the
  // fee inside their stored total. Calling those "free" and asking for a 100
  // deposit would contradict the amount the customer was charged.
  const legacy = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 2500, total: 2565 });
  eq(legacy.kind, 'shipping', 'a legacy fee is still the advance');
  eq(legacy.dueNow, 65, 'the legacy fee is read back from the stored total');
  eq(legacy.dueOnDelivery, 2500, 'the legacy balance is the subtotal');
  const legacyRemote = lib.advancePaymentSplit({ city: 'Aswan', subtotal: 2500, discount: 200, total: 2400 });
  eq(legacyRemote.dueNow, 100, 'the legacy remote fee survives a discount');
  eq(legacyRemote.dueOnDelivery, 2300, 'the discounted legacy balance is correct');

  const fractional = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 499.5, total: 564.5 });
  eq(fractional.dueNow, 65, 'a fractional total still charges the real fee');
  eq(fractional.dueOnDelivery, 499.5, 'the fractional balance is not rounded away');
  eq(fractional.dueNow + fractional.dueOnDelivery, 564.5, 'the fractional split still equals the total');

  const bigDiscount = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 2600, total: 50 });
  eq(bigDiscount.dueNow, 50, 'the advance can never exceed the order total');
  eq(bigDiscount.dueOnDelivery, 0, 'nothing is left to collect on delivery');

  const noCity = lib.advancePaymentSplit({ city: '', subtotal: 2600, total: 2500 });
  eq(noCity.kind, 'none', 'a missing city cannot promise an advance');
  eq(noCity.dueNow, 0, 'no amount is requested without a city');

  const empty = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 2500, total: 0 });
  eq(empty.dueNow, 0, 'a zero total requests nothing');
}

console.log('[4] the customer message names the advance and the balance');
{
  const order = {
    id: 'ZSH-ADVANCE-1',
    status: 'Pending',
    customer: 'Mona Ali',
    phone: '01000000000',
    city: 'Cairo',
    address: '1 Nile Street',
    items: [{ name: 'Dress', size: 'M', color: 'Black', qty: 1, price: 1200 }],
    subtotal: 1200,
    discount: 0,
    total: 1265,
  };
  const message = lib.buildOrderTelegramMessage(order, 'https://example.test/track');
  ok(message.includes('💳 الدفع قبل التجهيز'), 'payment block present');
  ok(message.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'), 'the shipping fee is the advance');
  ok(message.includes('• المتبقي عند الاستلام: 1,200 EGP'), 'the balance is stated');
  ok(message.includes(`• فودافون كاش / إنستاباي: ${NUMBER}`), 'the cash-in line is stated');
  ok(message.includes('ابعت صورة الإيصال'), 'the receipt instruction is stated');
  ok(message.includes('غير مسترد لو رفضت الاستلام'), 'refusal policy stated');
  ok(message.includes('مسترد بالكامل لو إحنا لغينا'), 'cancellation refund stated');
  ok(!message.includes('• المطلوب الآن: 0'), 'a zero advance is never printed');

  const free = lib.buildOrderTelegramMessage({
    ...order,
    subtotal: 2600,
    total: 2500,
    items: [{ name: 'Dress', size: 'M', color: 'Black', qty: 1, price: 2600 }],
  }, 'https://example.test/track');
  ok(free.includes('• الشحن: مجاني'), 'free shipping is still named');
  ok(free.includes('• المطلوب الآن: 100 EGP (عربون تأكيد — يتخصم من الإجمالي)'),
    'the free-shipping order asks for the deposit instead');
  ok(free.includes('• المتبقي عند الاستلام: 2,400 EGP'), 'the deposit is deducted from the total');

  const noCity = lib.buildOrderTelegramMessage({ ...order, city: '' }, 'https://example.test/track');
  ok(!noCity.includes('💳'), 'no city means no payment request');

  // A full discount can leave only the shipping fee to collect.
  const onlyShipping = lib.buildOrderTelegramMessage({
    ...order, subtotal: 1200, discount: 1200, total: 65,
  }, '');
  ok(onlyShipping.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'),
    'a tiny order still requests its shipping advance');
  ok(!onlyShipping.includes('المتبقي عند الاستلام'),
    'no delivery balance line is printed when nothing remains to collect');

  // Legacy shape: the fee lives inside the stored total, not in a column.
  const legacy = lib.buildOrderTelegramMessage({
    ...order, subtotal: 2500, discount: 0, total: 2565,
  }, '');
  ok(legacy.includes('• الشحن: 65 EGP'), 'a legacy fee inside the total is still named');
  ok(!legacy.includes('مجاني'), 'an order whose total includes 65 is never called free');
  ok(legacy.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'), 'the legacy advance is the fee charged');
  ok(legacy.includes('• المتبقي عند الاستلام: 2,500 EGP'), 'the legacy balance is the subtotal');
  ok(legacy.indexOf('• المجموع الفرعي: 2,500') < legacy.indexOf('• الشحن: 65 EGP')
    && legacy.indexOf('• الشحن: 65 EGP') < legacy.indexOf('• الإجمالي: 2,565'),
    'the legacy summary still reconciles subtotal + shipping = total');

  const legacyRemote = lib.buildOrderTelegramMessage({
    ...order, city: 'Aswan', subtotal: 2500, discount: 200, total: 2400,
  }, '');
  ok(legacyRemote.includes('• الشحن: 100 EGP'), 'the legacy remote fee is named');
  ok(legacyRemote.includes('• المطلوب الآن: 100 EGP (الشحن مقدمًا)'), 'the legacy remote advance is 100');
  ok(legacyRemote.includes('• المتبقي عند الاستلام: 2,300 EGP'), 'the legacy remote balance is correct');

  // Only an order still waiting for confirmation asks for money. Status-change
  // re-sends (Processing and later) must never ask an order to pay again.
  for (const status of ['Processing', 'Shipped', 'Delivered', 'Cancelled']) {
    const closed = lib.buildOrderTelegramMessage({ ...order, status }, '');
    ok(!closed.includes('💳'), `${status} re-send has no payment block`);
    ok(!closed.includes('المطلوب الآن:'), `${status} re-send asks for no advance`);
    ok(closed.includes('ردّ علينا بـ ✅'), `${status} re-send keeps the ordinary confirmation line`);
  }
  const confirmed = lib.buildOrderTelegramMessage({ ...order, status: 'Confirmed' }, '');
  ok(confirmed.includes('💳 الدفع قبل التجهيز'), 'a Confirmed order still asks for the advance');
}

console.log('[5] an unrecorded order never asks for money');
{
  const pending = lib.buildPendingOrderMessage({
    id: 'ZSH-PENDING-1',
    customer: 'Mona Ali',
    phone: '01000000000',
    city: 'Cairo',
    address: '1 Nile Street',
    items: [{ name: 'Dress', size: 'M', color: 'Black', qty: 1, price: 1200 }],
    subtotal: 1200,
    discount: 0,
    total: 1265,
  }, { reason: 'save_failed' });
  ok(!pending.includes('💳 الدفع قبل التجهيز'), 'no payment block in the outage alert');
  ok(!pending.includes('المطلوب الآن:'), 'no advance amount in the outage alert');
  ok(pending.includes('لم يُسجَّل'), 'the alert says the order was not stored');
}

console.log('[6] storefront surfaces carry the same rule');
{
  const cart = read('src/pages/CartPage.js');
  const track = read('src/pages/TrackOrder.js');
  const payment = read('src/lib/payment.mjs');
  const css = read('src/index.css');
  const cssSource = read('scripts/lib/css-original.css');

  ok(/advancePaymentSplit/.test(cart), 'checkout derives the split from the shared rule');
  ok(/Confirmation deposit \(deducted\)/.test(cart), 'checkout names the deposit row');
  ok(/Shipping \(in advance\)/.test(cart), 'checkout names the shipping row');
  ok(/Cash on delivery/.test(cart), 'checkout names the balance row');
  ok(/ADVANCE_PAYMENT_NUMBER/.test(cart) && /ADVANCE_PAYMENT_METHODS/.test(cart),
    'checkout shows the cash-in line');
  ok(/We never ask for card details/.test(cart), 'checkout promises no card details are collected');
  // The invoice has its own markup and its own guard, so assert those; the row
  // label alone is shared with the checkout and would pass either way.
  ok(/order-invoice-split-row is-advance/.test(cart), 'the invoice paints the deposit as the advance row');
  ok(/successAdvance\.kind === 'deposit'/.test(cart), 'the invoice only renders the deposit row for a deposit split');
  ok(/!success\.pending && successAdvance\.dueNow > 0/.test(cart),
    'a pending/outage order shows no split on the invoice');
  ok(/order-invoice-payment-note/.test(cart), 'confirmation invoice explains how to pay');

  ok(/advancePaymentSplit/.test(track), 'tracking derives the split from the shared rule');
  ok(/Shipping \(in advance\)/.test(track), 'tracking names the shipping advance');
  ok(/Confirmation deposit \(deducted\)/.test(track), 'tracking names the deposit');
  ok(/Cash on delivery/.test(track), 'tracking names the balance');
  ok(/track-payment-note/.test(track), 'tracking explains the payment before confirmation');
  ok(/'Delivered', 'Cancelled'/.test(track) && /showAdvance/.test(track),
    'a delivered or cancelled order shows no outstanding split');
  ok(/\{showAdvance && \([\s\S]{0,1600}?<\/div>\s*\)\}\s*\{awaitingPayment && \(/.test(track),
    'the pay-now note is rendered even when nothing is left on delivery');

  ok(/ADVANCE_PAYMENT_NUMBER = '01013380313'/.test(payment), 'the cash-in line is one constant');
  ok(/CONFIRMATION_DEPOSIT = 100/.test(payment), 'the deposit is one constant');

  for (const selector of ['.checkout-split', '.checkout-payment-note', '.order-invoice-payment-note', '.track-payment-note', '.order-invoice-totals .is-advance', '.track-total-row.track-split-row']) {
    ok(cssSource.includes(selector), `css source carries ${selector}`);
    ok(css.includes(selector), `generated css carries ${selector}`);
  }
  ok(/\.checkout-split-row,\s*\n\.checkout-split-row > span:last-child \{\s*\n\s*color: var\(--gold\);/.test(cssSource),
    'the advance figure is painted in the brand gold');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
