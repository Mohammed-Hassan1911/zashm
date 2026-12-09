/**
 * Advance payment before preparation (shipping or confirmation deposit).
 *
 *   node scripts/test-advance-payment.mjs
 *
 * The owner-approved policy lives in the Telegram/WhatsApp confirmation only:
 * the customer pays the shipping (65 / 100 EGP) before preparation, or a
 * 100 EGP confirmation deposit once shipping is free (subtotal >= 2,500 EGP),
 * deducted from the total; the rest stays cash on delivery.
 *
 * The storefront deliberately stays on plain "cash on delivery" copy — no
 * Vodafone Cash / InstaPay instructions on the website — so this suite also
 * guards against the payment wording leaking back into the UI. It proves the
 * split never adds money, that a legacy order keeps the fee inside its stored
 * total, and that an unrecorded or closed order is never asked to pay.
 */
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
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

const THRESHOLD = lib.FREE_SHIPPING_THRESHOLD;
const DEPOSIT = 200;
const NUMBER = '01013380313';

console.log('[1] server constants');
eq(THRESHOLD, 2500, 'free-shipping threshold is 2,500 EGP');
eq(lib.CONFIRMATION_DEPOSIT, DEPOSIT, 'confirmation deposit is 200 EGP for 2,500-4,000');
eq(lib.ADVANCE_PAYMENT_NUMBER, NUMBER, 'advance payment line is the support WhatsApp');

console.log('[2] the split never adds money to the order');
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
  eq(atThreshold.dueNow, 200, 'the deposit is 200 EGP at 2,500');
  eq(atThreshold.dueOnDelivery, 2300, 'the deposit is deducted from the total');

  const mid = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 4000, total: 4000 });
  eq(mid.dueNow, 200, 'orders up to 4,000 use the 200 EGP deposit');

  const above = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 4001, total: 4001 });
  eq(above.dueNow, 300, 'orders above 4,000 use the 300 EGP deposit');
  eq(above.dueOnDelivery, 3701, 'the 300 deposit is deducted from the total');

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

  const nullCost = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 1200, total: 1265, shippingCost: null });
  eq(nullCost.dueNow, 65, 'a null stored cost falls back to the stored totals');
  const textCost = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 1200, total: 1265, shippingCost: 'abc' });
  eq(textCost.dueNow, 65, 'a non-numeric stored cost falls back to the stored totals');
  const storedCost = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 900, total: 1020, shippingCost: 120 });
  eq(storedCost.dueNow, 120, 'an explicit stored cost wins');

  const noCity = lib.advancePaymentSplit({ city: '', subtotal: 2600, total: 2500 });
  eq(noCity.kind, 'none', 'a missing city cannot promise an advance');
  eq(noCity.dueNow, 0, 'no amount is requested without a city');

  const empty = lib.advancePaymentSplit({ city: 'Cairo', subtotal: 2500, total: 0 });
  eq(empty.dueNow, 0, 'a zero total requests nothing');

  for (const input of [
    { city: 'Cairo', subtotal: 1200, total: 1265 },
    { city: 'Aswan', subtotal: 1000, total: 1100 },
    { city: 'Cairo', subtotal: 2500, total: 2500 },
    { city: 'Aswan', subtotal: 3200, total: 3200 },
    { city: 'Cairo', subtotal: 2500, total: 2565 },
    { city: 'Aswan', subtotal: 2500, discount: 200, total: 2400 },
    { city: '', subtotal: 2500, total: 2500 },
    { city: 'Cairo', subtotal: 0, total: 0 },
    { city: 'Cairo', subtotal: 900, total: 1020, shippingCost: 120 },
    { city: 'Cairo', subtotal: 499.5, total: 564.5 },
  ]) {
    const split = lib.advancePaymentSplit(input);
    eq(split.dueNow + split.dueOnDelivery, split.total, `split equals the total: ${input.city || 'no city'}`);
  }
}

console.log('[3] the customer message names the advance and the balance');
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
  ok(message.includes('• بعد التحويل ابعت صورة للدفع'), 'the receipt instruction is the owner copy');
  ok(!message.includes('غير مسترد'), 'no refund-policy line is sent to the customer');
  ok(!message.includes('لو البيانات دي مظبوطة، حوّل'), 'no separate transfer-request closing line');
  ok(message.includes('✏️ ولو حابب تعدل أي حاجة ف البينات أو تضيف منتج زيادة'),
    'the edit offer is still there');
  ok(message.trimEnd().endsWith('وإحنا هنعدلها.'), 'the payment message ends on the edit offer');
  ok(!message.includes('• المطلوب الآن: 0'), 'a zero advance is never printed');

  const free = lib.buildOrderTelegramMessage({
    ...order,
    subtotal: 2600,
    total: 2500,
    items: [{ name: 'Dress', size: 'M', color: 'Black', qty: 1, price: 2600 }],
  }, 'https://example.test/track');
  ok(free.includes('• الشحن: مجاني'), 'free shipping is still named');
  ok(free.includes('• المطلوب الآن: 200 EGP (عربون تأكيد — يتخصم من الإجمالي)'),
    'the free-shipping order asks for the deposit instead');
  ok(free.includes('• المتبقي عند الاستلام: 2,300 EGP'), 'the deposit is deducted from the total');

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

console.log('[4] an unrecorded order never asks for money');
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

console.log('[5] the storefront keeps plain cash-on-delivery copy');
{
  ok(!existsSync(path.join(root, 'src/lib/payment.mjs')),
    'there is no browser payment module to drift from the server');

  const cart = read('src/pages/CartPage.js');
  const track = read('src/pages/TrackOrder.js');
  const home = read('src/pages/HomePage.js');
  const cssSource = read('scripts/lib/css-original.css');
  const css = read('src/index.css');

  ok(/Cash on delivery/.test(cart), 'checkout still names cash on delivery');
  ok(!/Vodafone|InstaPay|advancePaymentSplit|ADVANCE_PAYMENT/.test(cart),
    'checkout carries no cash-in or advance wording');
  ok(!/Vodafone|InstaPay|advancePaymentSplit|track-payment-note/.test(track),
    'tracking carries no cash-in or advance wording');
  ok(/Total amount/.test(track), 'tracking still shows the order total');
  ok(!/Vodafone|InstaPay/.test(home), 'the home page promises no transfer method');

  for (const selector of ['.checkout-split', '.checkout-payment-note', '.order-invoice-payment-note', '.track-payment-note', '.order-invoice-totals .is-advance', '.track-total-row.track-split-row']) {
    ok(!cssSource.includes(selector), `css source has no ${selector}`);
    ok(!css.includes(selector), `generated css has no ${selector}`);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
