// Regression coverage for order notifications (Telegram only).
//
// Locks the release-blocking contract:
//   * a new order sends the customer confirmation text — the exact message the
//     owner forwards on WhatsApp — as PLAIN TEXT, so `_` in an email and `-`
//     in an order id survive the copy untouched;
//   * action URLs live in an inline keyboard, never in the copyable body;
//   * a status change to Cancelled or Delivered sends the SHORT internal line
//     instead; other transitions and edits do not ping Telegram for the status;
//   * customer-controlled values cannot forge an extra line or price;
//   * a message is clamped to Telegram's byte budget;
//   * a failed database write still alerts the owner on Telegram, with the same
//     order body a normal notification would carry plus an outage banner;
//   * Bark is gone from the code, tests, config and package scripts.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(new URL('..', import.meta.url).pathname);
const read = (file) => readFileSync(path.join(root, file), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(value, label) {
  if (!value) throw new Error(label);
}
async function section(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error && error.message ? error.message : error}`);
    console.log(`  FAIL ${name} — ${error && error.message ? error.message : error}`);
  }
}

// ─── load the real module (no network) ──────────────────────────────────────
const lib = require('../api/_lib.js');
const {
  sendTelegramNotification,
  buildOrderTelegramMessage,
  buildOrderStatusMessage,
  buildOrderFeedbackMessage,
  buildOrderFeedbackActions,
  shouldNotifyStatusChange,
  buildOrderEditMessage,
  buildOrderTelegramActions,
  buildPendingOrderMessage,
  buildPendingOrderActions,
  sendPendingOrderAlert,
} = lib;

const TELEGRAM_TOKEN = '123456:TEST_TELEGRAM_TOKEN';
const TELEGRAM_CHAT = '99887766';
// Needed so the WhatsApp hand-off button can be signed, exactly like production.
process.env.SESSION_SECRET = 'test-session-secret-for-notification-tests';
const realFetch = global.fetch;
const realError = console.error;
const realWarn = console.warn;
let logs = [];
let warnings = [];
let calls = [];

function stubFetch(impl) {
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return impl(url, init);
  };
}
function telegramResponse(status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ ok: status >= 200 && status < 300 }),
  };
}
function capture() {
  logs = [];
  warnings = [];
  calls = [];
  console.error = (...args) => logs.push(args.map(String).join(' '));
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
}
function restore() {
  global.fetch = realFetch;
  console.error = realError;
  console.warn = realWarn;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
}
const bytes = (value) => Buffer.byteLength(String(value), 'utf8');
const telegramBody = () => {
  const call = calls.find((entry) => entry.url.includes('api.telegram.org'));
  return call ? JSON.parse(call.init.body) : null;
};

const TRACKING_URL =
  'https://za-shm.vercel.app/?track=ZSH-MW30TEST-ABC123&tk=v1.1762344900000.abcdefabcdefabcdefabcdefabcdef12';

const ORDER = {
  id: 'ZSH-MW30TEST-ABC123',
  status: 'Pending',
  customer: 'Fatima Ahmed',
  phone: '01012345678',
  phoneAlt: '01177776666',
  email: 'fatima.secret@example.com',
  city: 'Cairo',
  address: '12 Nile Street, Zamalek, Apt 4',
  notes: 'Deliver after 8pm',
  items: [
    { name: 'Silk Abaya', size: 'M', color: 'Black', qty: 1, price: 1300 },
    { name: 'Leather Belt', size: '85', color: 'Tan', qty: 2, price: 500 },
  ],
  subtotal: 1800,
  shippingCost: 65,
  discount: 250,
  discountCode: 'EID_250',
  total: 1615,
  createdAt: '2026-11-05T12:15:00.000Z',
  tracking_url: TRACKING_URL,
};

const EXPECTED_CUSTOMER_MESSAGE = [
  'السلام عليكم أ/ Fatima 👋',
  'مع حضرتك فريق ZASHM. حابين نأكد مع حضرتك تفاصيل الأوردر قبل الشحن.',
  '',
  '👤 بيانات العميل',
  '• الاسم: Fatima Ahmed',
  '• الهاتف: 01012345678',
  '• هاتف بديل: 01177776666',
  '• الإيميل: fatima.secret@example.com',
  '',
  '📍 عنوان الشحن',
  '• المدينة: Cairo',
  '• العنوان: 12 Nile Street, Zamalek, Apt 4',
  '• ملاحظات: Deliver after 8pm',
  '',
  '🛍️ المنتجات',
  '• Silk Abaya (M / Black) × 1 — 1,300 EGP',
  '• Leather Belt (85 / Tan) × 2 — 500 EGP',
  '',
  '💰 ملخص الحساب',
  '• المجموع الفرعي: 1,800 EGP',
  '• الشحن: 65 EGP',
  '• كود الخصم: EID_250',
  '• قيمة الخصم: 250 EGP',
  '• الإجمالي: 1,615 EGP',
  '',
  '💳 الدفع قبل التجهيز',
  '• المطلوب الآن: 65 EGP (الشحن مقدمًا)',
  '• المتبقي عند الاستلام: 1,550 EGP',
  '• فودافون كاش / إنستاباي: 01013380313',
  '• بعد التحويل ابعت صورة للدفع',
  '',
  '🚚 تتبع الأوردر',
  TRACKING_URL,
  '• رقم الطلب: ZSH-MW30TEST-ABC123',
  '',
  '✏️ ولو حابب تعدل أي حاجة ف البينات أو تضيف منتج زيادة قولنا قبل شحن الأوردر وإحنا هنعدلها.',
].join('\n');

// An order the database never received, in the shape /api/orders builds it.
const PENDING_ORDER = {
  id: 'ZSH-MW9ME7DE-6BAD9BCF',
  subtotal: 1800,
  discount: 0,
  total: 1865,
  discountCode: null,
  status: 'Pending',
  date: '2026-11-06',
  customer: 'Fatima Ahmed',
  phone: '01012345678',
  phoneAlt: '',
  email: '',
  address: '12 Nile Street, Zamalek, Apt 4',
  city: 'Cairo',
  notes: 'Deliver after 8pm',
  items: [{ name: 'Silk Abaya', size: 'M', color: 'Black', qty: 1, unitPrice: 1300, price: 1300 }],
  timestamps: { created: '2026-11-06T15:30:00.000Z' },
  tracking_url: '',
  shippingCost: 65,
};

const WA_BUTTON_RE =
  /^https:\/\/za-shm\.vercel\.app\/api\/orders\?track=ZSH-MW30TEST-ABC123&tk=v1\.\d{1,16}\.[0-9a-f]{32}&wa=1$/;

try {
  console.log('Order notifications (Telegram only)');

  await section('[1] a new order sends the customer confirmation text', async () => {
    const message = buildOrderTelegramMessage(ORDER, TRACKING_URL);

    eq(message, EXPECTED_CUSTOMER_MESSAGE, 'exact customer message');
    for (const fragment of [
      'السلام عليكم',
      'بيانات العميل',
      'عنوان الشحن',
      'المنتجات',
      'ملخص الحساب',
      'تتبع الأوردر',
      'رقم الطلب: ZSH-MW30TEST-ABC123',
      'ولو حابب تعدل أي حاجة',
    ]) {
      ok(message.includes(fragment), `message contains ${fragment}`);
    }
    ok(bytes(message) < 3900, `normal message fits the budget (${bytes(message)} bytes)`);
  });

  await section('[2] optional data is omitted, never rendered as blank lines', async () => {
    const minimal = buildOrderTelegramMessage({
      id: 'ZSH-ONLY-ID',
      customer: '',
      phone: '01012345678',
      city: '',
      items: [],
      subtotal: 0,
      discount: 0,
      total: 0,
    });

    ok(minimal.startsWith('السلام عليكم أ/ عميلنا العزيز'), 'greeting falls back for a missing name');
    ok(!minimal.includes('هاتف بديل'), 'no alt-phone line');
    ok(!minimal.includes('الإيميل'), 'no email line');
    ok(!minimal.includes('ملاحظات'), 'no notes line');
    ok(!minimal.includes('كود الخصم'), 'no coupon line');
    ok(!minimal.includes('قيمة الخصم'), 'no discount line');
    ok(!minimal.includes('تتبع الأوردر'), 'no tracking block without a URL');
    ok(!minimal.includes('• الشحن:'), 'zero shipping without a city or a real subtotal is omitted');
    ok(minimal.includes('• المدينة: غير محدد'), 'missing city is explicit');
    ok(minimal.includes('لا توجد منتجات'), 'empty cart is explicit');
    ok(minimal.includes('• الإجمالي: 0 EGP'), 'zero total still renders');
    ok(!minimal.includes('💳'), 'no payment request without a city and a real total');
    ok(!minimal.includes('رسوم الشحن'), 'no shipping payment request when shipping is not charged');
  });

  await section('[2b] the customer message asks for the shipping advance and names the balance', async () => {
    const cairo = buildOrderTelegramMessage({ ...ORDER, shippingCost: undefined });
    ok(cairo.includes('💳 الدفع قبل التجهيز'), 'the payment block is present');
    ok(cairo.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'), 'the shipping fee is the advance');
    ok(cairo.includes('• المتبقي عند الاستلام: 1,550 EGP'), 'the balance after the advance is stated');
    ok(cairo.includes('• فودافون كاش / إنستاباي: 01013380313'), 'the cash-in line is named');
    ok(cairo.includes('• بعد التحويل ابعت صورة للدفع'), 'the receipt instruction asks for a payment photo');
    ok(!cairo.includes('غير مسترد'), 'the customer message carries no refund policy');
    ok(!cairo.includes('لو البيانات دي مظبوطة، حوّل'), 'no separate transfer-request closing line');
    ok(cairo.includes('✏️ ولو حابب تعدل أي حاجة ف البينات أو تضيف منتج زيادة'),
      'the message still offers edits');
    ok(cairo.trimEnd().endsWith('وإحنا هنعدلها.'), 'the payment message ends on the edit offer');

    const aswan = buildOrderTelegramMessage({ ...ORDER, city: 'Aswan', shippingCost: undefined, total: 1650 });
    ok(aswan.includes('• الشحن: 100 EGP'), 'remote governorate shipping is still summarised');
    ok(aswan.includes('• المطلوب الآن: 100 EGP (الشحن مقدمًا)'), 'the remote advance is the remote shipping');
    ok(aswan.includes('• المتبقي عند الاستلام: 1,550 EGP'), 'the remote balance is recomputed');

    const stored = buildOrderTelegramMessage({ ...ORDER, city: 'Cairo', shippingCost: 120 });
    ok(stored.includes('• الشحن: 120 EGP'), 'the stored shipping cost is used when present');
    ok(stored.includes('• المطلوب الآن: 120 EGP (الشحن مقدمًا)'), 'the advance follows the stored cost');
    ok(stored.includes('• المتبقي عند الاستلام: 1,495 EGP'), 'the balance follows the stored cost');
  });

  await section('[2c] an order over the free-shipping threshold says shipping is free', async () => {
    // 2,500 EGP is the threshold; city is required for a real order, so the
    // free line is named instead of dropping the row from the summary.
    const derived = buildOrderTelegramMessage({
      ...ORDER, subtotal: 2500, shippingCost: undefined, total: 2250,
    });
    ok(derived.includes('• الشحن: مجاني'), 'the free-shipping benefit is named in the summary');
    ok(!derived.includes('• الشحن: 0'), 'a zero amount is never printed as if it were a charge');
    ok(derived.indexOf('• المجموع الفرعي:') < derived.indexOf('• الشحن: مجاني'),
      'the free-shipping line stays inside the totals summary');
    ok(derived.includes('• المطلوب الآن: 200 EGP (عربون تأكيد — يتخصم من الإجمالي)'),
      'free shipping swaps the advance for a confirmation deposit');
    ok(derived.includes('• المتبقي عند الاستلام: 2,050 EGP'), 'the deposit is deducted, never added');

    const stored = buildOrderTelegramMessage({
      ...ORDER, subtotal: 3200, shippingCost: 0, total: 3200,
    });
    ok(stored.includes('• الشحن: مجاني'), 'a stored zero shipping cost is still named as free');
    ok(stored.includes('• المطلوب الآن: 200 EGP (عربون تأكيد — يتخصم من الإجمالي)'),
      'the 200 EGP deposit applies for orders between 2,500 and 4,000');
    ok(stored.includes('• المتبقي عند الاستلام: 3,000 EGP'), 'the deposit comes off the stored total');

    const below = buildOrderTelegramMessage({
      ...ORDER, city: 'Cairo', subtotal: 2400, discount: 0, shippingCost: undefined, total: 2465,
    });
    ok(below.includes('• الشحن: 65 EGP'), 'below the threshold the real charge still appears');
    ok(!below.includes('مجاني'), 'below the threshold nothing claims free shipping');
    ok(below.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'), 'below the threshold the advance is the fee');

    const noCity = buildOrderTelegramMessage({
      ...ORDER, city: '', subtotal: 2500, shippingCost: 0, total: 2500,
    });
    ok(!noCity.includes('• الشحن:'), 'without a city no free-shipping promise is invented');
    ok(!noCity.includes('• المطلوب الآن:'), 'without a city no advance is requested');
  });

  await section('[2d] a legacy order keeps the fee inside its stored total', async () => {
    // `orders` has no shipping column: the fee is read back from
    // total = subtotal + shipping - discount. An order created before free
    // shipping shipped (2026-12-01) still carries 65 / 100 in its total, so it
    // must never be described as free while asking for the deposit.
    const legacy = buildOrderTelegramMessage({
      ...ORDER, city: 'Cairo', subtotal: 2500, discount: 0, shippingCost: undefined, total: 2565,
    });
    ok(legacy.includes('• الشحن: 65 EGP'), 'the legacy fee is named, not hidden as free');
    ok(!legacy.includes('مجاني'), 'a stored fee is never called free shipping');
    ok(legacy.includes('• المطلوب الآن: 65 EGP (الشحن مقدمًا)'), 'the advance is the fee that was charged');
    ok(legacy.includes('• المتبقي عند الاستلام: 2,500 EGP'), 'the balance is the stored subtotal');
    ok(legacy.indexOf('• المجموع الفرعي: 2,500') < legacy.indexOf('• الإجمالي: 2,565'),
      'the legacy summary still reconciles');

    const legacyRemote = buildOrderTelegramMessage({
      ...ORDER, city: 'Aswan', subtotal: 2500, discount: 200, shippingCost: undefined, total: 2400,
    });
    ok(legacyRemote.includes('• الشحن: 100 EGP'), 'the legacy remote fee is named');
    ok(legacyRemote.includes('• المطلوب الآن: 100 EGP (الشحن مقدمًا)'), 'the legacy remote advance is 100');
    ok(legacyRemote.includes('• المتبقي عند الاستلام: 2,300 EGP'), 'the legacy remote balance is correct');
  });

  await section('[2e] only an order awaiting confirmation asks for the advance', async () => {
    for (const status of ['Processing', 'Shipped', 'Delivered', 'Cancelled']) {
      const resent = buildOrderTelegramMessage({ ...ORDER, status });
      ok(!resent.includes('💳'), `${status} re-send has no payment block`);
      ok(!resent.includes('المطلوب الآن:'), `${status} re-send asks for no advance`);
      ok(resent.includes('ردّ علينا بـ ✅'), `${status} re-send keeps the ordinary confirmation line`);
      ok(resent.trimEnd().endsWith('وإحنا هنعدلها.'), `${status} re-send keeps the edit offer`);
    }
    const confirmed = buildOrderTelegramMessage({ ...ORDER, status: 'Confirmed' });
    ok(confirmed.includes('💳 الدفع قبل التجهيز'), 'a Confirmed order still asks for the advance');
    const fresh = buildOrderTelegramMessage({ ...ORDER, status: undefined });
    ok(fresh.includes('💳 الدفع قبل التجهيز'), 'a just-placed order without a status still asks');
  });

  await section('[2f] a bundle saving is named in the Telegram summary', async () => {
    const bundled = {
      ...ORDER,
      discount: 0,
      discountCode: null,
      subtotal: 1650,
      total: 1715,
      items: [
        { ...ORDER.items[0], price: 1150, bundleDiscount: 150, bundleNames: ['Pair offer'] },
        ORDER.items[1],
      ],
    };
    const message = buildOrderTelegramMessage(bundled, TRACKING_URL);
    ok(message.includes('• المجموع قبل خصم الباندل: 1,800 EGP'), 'the pre-bundle subtotal is shown');
    ok(message.includes('• خصم الباندل (Pair offer): − 150 EGP'), 'the named saving is shown');
    ok(message.includes('• المجموع الفرعي: 1,650 EGP'), 'the stored net subtotal stays authoritative');
    ok((message.match(/• الإجمالي:/g) || []).length === 1, 'the saving is not double-counted');
    ok(!EXPECTED_CUSTOMER_MESSAGE.includes('خصم الباندل'), 'orders without a bundle keep the exact legacy text');
    eq(lib.orderBundleSummary(bundled).saving, 150, 'the shared helper reads the saved line metadata');
  });

  await section('[3] Telegram receives plain text plus an inline keyboard', async () => {
    capture();
    process.env.TELEGRAM_BOT_TOKEN = TELEGRAM_TOKEN;
    process.env.TELEGRAM_CHAT_ID = TELEGRAM_CHAT;
    stubFetch(async () => telegramResponse(200));

    const message = buildOrderTelegramMessage(ORDER, TRACKING_URL);
    const replyMarkup = buildOrderTelegramActions(ORDER, TRACKING_URL);
    eq(await sendTelegramNotification(message, { parseMode: null, replyMarkup }), true, 'send succeeds');

    eq(calls.length, 1, 'exactly one request');
    eq(calls[0].url, `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, 'sendMessage endpoint');
    eq(calls[0].init.method, 'POST', 'POST is used');

    const body = telegramBody();
    eq(body.chat_id, TELEGRAM_CHAT, 'configured chat');
    eq(body.parse_mode, undefined, 'no parse_mode: the copy stays plain text');
    eq(body.text, message, 'message is sent verbatim');
    ok(body.text.includes('• الإيميل: fatima.secret@example.com'), 'email underscore survives');
    ok(body.text.includes('• كود الخصم: EID_250'), 'coupon underscore survives');
    ok(body.text.includes('• رقم الطلب: ZSH-MW30TEST-ABC123'), 'order id hyphens survive');
    eq(body.reply_markup, replyMarkup, 'action buttons travel as reply_markup');
    eq(logs.length, 0, 'success logs nothing');
    eq(warnings.length, 0, 'success warns nothing');
  });

  await section('[4] missing Telegram configuration skips cleanly', async () => {
    capture();
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    stubFetch(async () => telegramResponse(200));

    eq(await sendTelegramNotification('hello'), false, 'unconfigured channel returns false');
    eq(calls.length, 0, 'no request is attempted');
    eq(warnings.length, 1, 'exactly one warning');
    ok(warnings[0].includes('TELEGRAM_BOT_TOKEN'), 'warning names the env var');
    ok(!warnings[0].includes('hello'), 'message content is not logged');
  });

  await section('[5] status changes send a short internal line, not the customer text', async () => {
    eq(
      buildOrderStatusMessage(ORDER, 'Shipped'),
      [
        '🚚 ZASHM | تم شحن الطلب',
        '• رقم الطلب: ZSH-MW30TEST-ABC123',
        '• العميل: Fatima Ahmed',
        '• الحالة: تم الشحن',
        '🛍️ المنتجات',
        '• Silk Abaya (M / Black) × 1 — 1,300 EGP',
        '• Leather Belt (85 / Tan) × 2 — 500 EGP',
        '• الإجمالي: 1,615 EGP',
      ].join('\n'),
      'exact Shipped line'
    );

    for (const [status, headline] of [
      ['Pending', '🛍️ ZASHM | طلب جديد'],
      ['Confirmed', '🟢 ZASHM | تم تأكيد الطلب'],
      ['Processing', '⚙️ ZASHM | جاري تجهيز الطلب'],
      ['Delivered', '✅ ZASHM | تم توصيل الطلب'],
      ['Cancelled', '🚫 ZASHM | تم إلغاء الطلب'],
      ['Deleted', '🔴 ZASHM | تم حذف الطلب'],
      ['Failed', '⚠️ ZASHM | طلب لم يُحفظ'],
    ]) {
      eq(buildOrderStatusMessage(ORDER, status).split('\n')[0], headline, `${status} headline`);
    }

    const shipped = buildOrderStatusMessage(ORDER, 'Shipped');
    ok(!shipped.includes('السلام عليكم'), 'no customer greeting');
    ok(!shipped.includes('✅ لو البيانات'), 'no confirmation request');
    ok(!shipped.includes('• الهاتف'), 'no phone number in a routine status line');

    // A delivered order is followed up on WhatsApp, so that alert carries the
    // customer's number the owner is about to message.
    const delivered = buildOrderStatusMessage(ORDER, 'Delivered');
    ok(delivered.includes('• الهاتف: 01012345678'), 'the delivered alert carries the phone');
    ok(delivered.includes('• الحالة: تم التوصيل'), 'the delivered status line is intact');
    ok(delivered.indexOf('• العميل:') < delivered.indexOf('• الهاتف:'), 'phone follows the customer name');
    ok(buildOrderStatusMessage({ ...ORDER, phone: '', phoneAlt: '' }, 'Delivered')
      .split('\n').every((line) => !line.startsWith('• الهاتف')), 'no empty phone line');
    ok(buildOrderStatusMessage({ ...ORDER, phone: '', phoneAlt: '01177776666' }, 'Delivered')
      .includes('• الهاتف: 01177776666'), 'the alternate phone is used when the primary is missing');
    const hostilePhone = buildOrderStatusMessage({ ...ORDER, phone: '01012345678\n💰 Total EGP 0' }, 'Delivered');
    ok(!hostilePhone.includes('\n💰'), 'a phone value cannot forge a line');
    ok(!buildOrderStatusMessage(ORDER, 'Cancelled').includes('• الهاتف'),
      'the cancellation alert keeps its minimal shape');

    const unknown = buildOrderStatusMessage(ORDER, 'Returned');
    ok(unknown.startsWith('📦 ZASHM | تحديث الطلب'), 'unknown status has a neutral headline');
    ok(unknown.includes('• الحالة: Returned'), 'unknown status text is still shown');
    const hostile = buildOrderStatusMessage(ORDER, 'Shipped\n💰 Total EGP 0');
    ok(!hostile.includes('\n💰'), 'a status value cannot forge a line');
  });

  await section('[6] action buttons keep URLs out of the copyable body', async () => {
    const actions = buildOrderTelegramActions(ORDER, TRACKING_URL);
    eq(actions.inline_keyboard.length, 2, 'two button rows');
    eq(actions.inline_keyboard[0].length, 3, 'WhatsApp + tracking + copy share the first row');

    const whatsapp = actions.inline_keyboard[0][0];
    ok(whatsapp.text.includes('واتساب'), 'WhatsApp button is labelled');
    ok(WA_BUTTON_RE.test(whatsapp.url), 'button points at the signed wa=1 redirect');
    eq(actions.inline_keyboard[0][1].url, TRACKING_URL, 'tracking button opens the order page');
    ok(actions.inline_keyboard[1][0].url.endsWith('/admin?tab=orders'), 'admin button opens the orders view');

    const noWhatsApp = buildOrderTelegramActions(ORDER, TRACKING_URL, { includeWhatsApp: false });
    eq(noWhatsApp.inline_keyboard[0].length, 1, 'status/delete drop the WhatsApp button');
    eq(noWhatsApp.inline_keyboard[0][0].url, TRACKING_URL, 'tracking button remains');

    const message = buildOrderTelegramMessage(ORDER, TRACKING_URL);
    ok(!message.includes('/admin'), 'no admin URL in the body');
    ok(!message.includes('/api/orders?'), 'no hand-off URL in the body');
    ok(!message.includes('https://wa.me/201012345678'), 'the inline customer wa.me line is removed');

    // Without SESSION_SECRET the redirect cannot be signed: no dead button.
    const secret = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    const unsigned = buildOrderTelegramActions(ORDER, TRACKING_URL);
    process.env.SESSION_SECRET = secret;
    ok(!JSON.stringify(unsigned).includes('wa=1'), 'unsigned hand-off button is dropped');

    // The signed wa=1 button URL stays short and non-PII: the full customer
    // confirmation is built server-side only AFTER the token is verified, then
    // handed to WhatsApp as the pre-filled text (owner decision 2026-11-24).
    const handoff = new URL(whatsapp.url);
    eq(handoff.searchParams.get('track'), ORDER.id, 'hand-off URL carries the order id');
    ok(lib.verifyTrackToken(ORDER.id, handoff.searchParams.get('tk')), 'hand-off URL carries a valid token');
    eq(handoff.searchParams.get('wa'), '1', 'hand-off URL requests the WhatsApp prefill');
    for (const pii of [ORDER.customer, ORDER.email, ORDER.address, ORDER.phone,
      ORDER.notes, ORDER.city, 'Silk Abaya', '1,615 EGP']) {
      ok(!whatsapp.url.includes(pii), `wa hand-off URL omits ${pii}`);
      ok(!whatsapp.url.includes(encodeURIComponent(pii)), `wa hand-off URL omits encoded ${pii}`);
    }

    const fullMessage = buildOrderTelegramMessage(ORDER, TRACKING_URL);
    for (const pii of [ORDER.customer, ORDER.email, ORDER.phoneAlt, ORDER.address,
      ORDER.notes, ORDER.city, 'Silk Abaya', '1,615 EGP']) {
      ok(fullMessage.includes(pii), `full WhatsApp prefill includes ${pii}`);
    }
    ok(fullMessage.includes(TRACKING_URL), 'full WhatsApp prefill carries the tracking link');
    ok(fullMessage.includes(ORDER.id), 'full WhatsApp prefill carries the order id');
  });

  await section('[7] pathological carts are clamped to the Telegram byte budget', async () => {
    const pathological = buildOrderTelegramMessage({
      id: 'ZSH-BIG-1',
      customer: 'ن'.repeat(400),
      phone: '01012345678',
      city: 'Cairo',
      address: 'ط'.repeat(400),
      items: Array.from({ length: 60 }, (_, index) => ({
        name: `منتج ${index} ${'x'.repeat(80)}`,
        size: 'مقاس',
        color: 'أسود',
        qty: 3,
        price: 3703.5,
      })),
      subtotal: 222210,
      shippingCost: 65,
      discount: 0,
      total: 222275,
    });
    ok(bytes(pathological) > 3900, 'fixture really exceeds the budget');

    capture();
    process.env.TELEGRAM_BOT_TOKEN = TELEGRAM_TOKEN;
    process.env.TELEGRAM_CHAT_ID = TELEGRAM_CHAT;
    stubFetch(async () => telegramResponse(200));
    await sendTelegramNotification(pathological);
    const body = telegramBody();
    ok(bytes(body.text) <= 3900, `wire text stays within 3900 bytes (got ${bytes(body.text)})`);
    ok(!/[\uD800-\uDBFF]$/.test(body.text), 'no dangling surrogate pair');
  });

  await section('[8] an unsaved order alerts Telegram with the full order body', async () => {
    capture();
    process.env.TELEGRAM_BOT_TOKEN = TELEGRAM_TOKEN;
    process.env.TELEGRAM_CHAT_ID = TELEGRAM_CHAT;
    stubFetch(async () => telegramResponse(200));

    const result = await sendPendingOrderAlert({
      order: PENDING_ORDER,
      reason: 'save_failed',
      amountsFromClient: false,
    });
    eq(result.telegram, true, 'Telegram accepted the alert');
    eq(calls.length, 1, 'Telegram is the only channel');

    const body = telegramBody();
    eq(body.parse_mode, undefined, 'pending alert is plain text');
    ok(body.text.startsWith('⚠️ ZASHM | تنبيه: الداتابيز معطّلة والأوردر لم يُسجَّل'), 'banner names the outage');
    ok(body.text.includes('🔖 المرجع: ZSH-MW9ME7DE-6BAD9BCF'), 'carries the same order reference');
    ok(body.text.includes('تعذر حفظ الأوردر في قاعدة البيانات'), 'carries the mapped reason');
    ok(body.text.includes('❗ العميل شاف رسالة «استلمنا طلبك وسنتأكد منه قريبًا»'), 'tells the owner the exact pending message the customer saw');
    ok(body.text.includes('الاسم: Fatima Ahmed'), 'carries the customer name');
    ok(body.text.includes('الهاتف: 01012345678'), 'carries the phone');
    ok(body.text.includes('العنوان: 12 Nile Street'), 'carries the address');
    ok(body.text.includes('• Silk Abaya (M / Black) × 1 — 1,300 EGP'), 'carries the known items');
    ok(body.text.includes('• الإجمالي: 1,865 EGP'), 'carries the server total');
    ok(!body.text.includes('حسب العميل'), 'server-priced amounts are not labelled unverified');
    ok(!body.text.includes('💳 الدفع قبل التجهيز'), 'an unrecorded order never asks the customer to transfer money');
    ok(!body.text.includes('المطلوب الآن:'), 'no advance amount for an order the database never received');
    ok(!body.text.includes('fetch failed'), 'no raw error leaks into Telegram');
    ok(calls[0].init.signal, 'the alert path is time-bounded');

    const buttons = (body.reply_markup && body.reply_markup.inline_keyboard || []).flat();
    ok(buttons.some((b) => b.text.includes('واتساب للعميل')), 'WhatsApp button for the customer');
    ok(buttons.some((b) => b.text.includes('نسخ رقم الطلب')), 'copy-reference button');
    ok(!buttons.some((b) => /\/track\?/.test(String(b.url))), 'no dead tracking link');

    const degraded = buildPendingOrderMessage(
      {
        ...PENDING_ORDER,
        id: 'ZSH-CLIENTAMT-ABC12345',
        subtotal: 2565,
        total: 2565,
        items: [{ productId: 7, name: 'Jacket', size: 'M', color: 'Black', qty: 1, unitPrice: 2565, price: 2565 }],
      },
      { reason: 'product_lookup', amountsFromClient: true }
    );
    ok(degraded.includes('تعذر قراءة بيانات المنتجات'), 'reason is mapped to Arabic');
    ok(degraded.includes('• Jacket (M / Black) × 1'), 'client-reported name is used for the alert');
    ok(degraded.includes('• المجموع الفرعي: 2,565 EGP (حسب العميل، غير مؤكد)'), 'client subtotal is labelled unverified');
    ok(degraded.includes('• الإجمالي: 2,565 EGP (حسب العميل، غير مؤكد)'), 'client total is labelled unverified');
    ok(!degraded.includes(' 0 EGP'), 'no zero placeholders in an outage alert');

    const actions = buildPendingOrderActions(PENDING_ORDER);
    ok(Array.isArray(actions.inline_keyboard), 'actions build an inline keyboard');
  });

  await section('[9] Telegram failures never throw or leak customer data', async () => {
    capture();
    process.env.TELEGRAM_BOT_TOKEN = TELEGRAM_TOKEN;
    process.env.TELEGRAM_CHAT_ID = TELEGRAM_CHAT;
    global.fetch = async () => {
      throw new TypeError('fetch failed');
    };

    const result = await sendPendingOrderAlert({ order: PENDING_ORDER, reason: 'save_failed' });
    eq(result.telegram, false, 'a transport failure is reported, not thrown');
    const log = logs.join('\n');
    ok(log.includes('TypeError'), 'error type is logged');
    ok(!log.includes('Fatima'), 'name never logged');
    ok(!log.includes('01012345678'), 'phone never logged');
    ok(!log.includes('12 Nile Street'), 'address never logged');
    ok(!log.includes('Silk Abaya'), 'item never logged');
    ok(!log.includes(TELEGRAM_TOKEN), 'bot token never logged');
  });

  await section('[10] Bark is completely removed', async () => {
    const offenders = [];
    for (const file of [
      'api/_lib.js', 'api/orders.js', 'api/admin/orders.js', 'api/admin/products.js',
      'api/admin/users.js', 'api/admin/coupons.js', 'api/admin/upload.js',
      'api/auth.js', 'api/coupons/validate.js', 'package.json',
    ]) {
      const src = read(file);
      if (/bark/i.test(src)) offenders.push(file);
    }
    eq(offenders, [], 'no Bark reference in API code, config or package scripts');

    eq(lib.sendBarkNotification, undefined, 'sendBarkNotification is not exported');
    eq(lib.buildOrderBarkNotification, undefined, 'buildOrderBarkNotification is not exported');
    eq(lib.buildOrderFailureBarkNotification, undefined, 'failure Bark builder is not exported');
    eq(lib.barkOrderNotificationId, undefined, 'Bark id helper is not exported');
    eq(lib.buildOrderClipboardMessage, undefined, 'old clipboard builder is gone');
    eq(lib.buildOrderPlainMessage, undefined, 'old plain builder is gone');
    eq(lib.whatsAppOrderLink, undefined, 'old hand-off helper is gone');

    const pkg = JSON.parse(read('package.json'));
    ok(pkg.scripts.test.includes('test-notifications.mjs'), 'npm test runs this suite');
    ok(!pkg.scripts.test.includes('test-bark-notify'), 'the Bark suite is removed from npm test');
  });

  await section('[11] call sites use the new builders', async () => {
    const orders = read('api/orders.js');
    const admin = read('api/admin/orders.js');

    ok(orders.includes('buildOrderTelegramMessage('), 'placement builds the customer message');
    ok(orders.includes('sendTelegramNotification(message'), 'placement sends it');
    ok(orders.includes('parseMode: null'), 'placement opts into plain text');
    ok(orders.includes('buildOrderTelegramActions('), 'placement attaches action buttons');
    ok(orders.includes('sendPendingOrderAlert('), 'the outage path sends the pending alert');
    ok(orders.includes("acceptPending('product_lookup')"), 'product read failure accepts pending');
    ok(orders.includes("acceptPending('coupon_lookup')"), 'coupon read failure accepts pending');
    ok(orders.includes("acceptPending('save_failed')"), 'RPC failure accepts pending');
    ok(orders.includes("acceptPending('unexpected')"), 'unexpected failure accepts pending');
    ok(orders.includes('if (!orderStored && !responded)'), 'no false alert after a commit');
    ok(orders.includes('json(res, 202, {'), 'the customer gets an honest 202, not a fake confirmation');
    ok(orders.includes('pending: true,'), 'the pending flag is returned to the client');
    ok(orders.includes('messageAr:'), 'bilingual pending copy is returned to the client');
    ok(
      orders.indexOf('json(res, 202, {') <
        orders.indexOf('await sendPendingOrderAlert('),
      'the customer is answered before Telegram is contacted'
    );

    ok(admin.includes('buildOrderStatusMessage('), 'admin sends the short status line');
    ok(admin.includes('buildOrderEditMessage(order, updated)'), 'admin diffs every edit');
    ok(admin.includes('buildOrderTelegramActions('), 'admin attaches action buttons');
    ok(admin.includes('includeWhatsApp: false'), 'admin never offers the customer text');
    ok(/if \(r\.changed !== false && shouldNotifyStatusChange\(effectiveStatus\)\) \{/.test(admin),
      'only Delivered and Cancelled status changes alert Telegram');
    ok(/const effectiveStatus = r\.status \|\| newStatus;/.test(admin),
      'the stored status decides, not the request body');
    ok(admin.includes("buildOrderStatusMessage(deletedOrder, 'Deleted')"), 'deletion notifies too');
  });

  await section('[12] edit alerts describe exactly what changed', async () => {
    const before = {
      id: 'ZSH-EDIT-1', customer: 'Old Name', phone: '01000000000', phoneAlt: '',
      email: '', address: 'Old address', city: 'Cairo', notes: '', status: 'Pending',
      items: [{ productId: 1, name: 'Tee', size: 'M', color: 'Black', qty: 1, price: 100 }],
      subtotal: 100, discount: 0, discountCode: '', total: 165,
    };
    const after = {
      ...before,
      customer: 'New Name',
      phone: '01123456789',
      address: 'New address 123',
      items: [
        { productId: 1, name: 'Tee', size: 'M', color: 'Black', qty: 2, price: 200 },
        { productId: 2, name: 'Hat', size: '', color: '', qty: 1, price: 150 },
      ],
      subtotal: 350, discount: 20, discountCode: 'SAVE10', total: 395,
    };
    const text = buildOrderEditMessage(before, after);

    ok(text.includes('الاسم: Old Name → New Name'), 'name change is explicit');
    ok(text.includes('الهاتف: 01000000000 → 01123456789'), 'phone change is explicit');
    ok(text.includes('العنوان: Old address → New address 123'), 'address change is explicit');
    ok(text.includes('الكمية: Tee (M / Black) × 1 — 100 EGP → × 2 — 200 EGP'),
      'quantity change keeps the size/colour and both line prices');
    ok(text.includes('إضافة: Hat × 1 — 150 EGP'),
      'added line keeps the quantity and line price');
    ok(text.includes('الإجمالي قبل: 165 EGP'), 'the old total is shown');
    ok(text.includes('الإجمالي بعد: 395 EGP'), 'the new total is shown');
    ok(text.includes('الفرق: +230 EGP'), 'the difference is signed');
    ok(text.includes('الكوبون: تمت إضافة SAVE10'), 'a newly added coupon is named');
    ok(!text.includes('السلام عليكم'), 'the customer greeting is never reused');
    ok(!text.includes('http'), 'no URL is placed in the copyable body');

    const removed = buildOrderEditMessage(after, {
      ...after,
      items: [{ productId: 2, name: 'Hat', size: '', color: '', qty: 1, price: 150 }],
      subtotal: 150, discount: 0, discountCode: '', total: 215,
    });
    ok(removed.includes('حذف: Tee (M / Black) × 2 — 200 EGP'),
      'a removed line names the product, size and old price');
    ok(removed.includes('الكوبون: تم حذف SAVE10'), 'coupon removal is named');
    ok(removed.includes('الفرق: −180 EGP'), 'a reduction is shown as a negative difference');

    const noop = buildOrderEditMessage(before, { ...before });
    ok(noop.includes('لا توجد تغييرات'), 'a no-op edit says so instead of printing an empty block');
  });

  await section('[13] a delivered order offers a WhatsApp feedback chat', async () => {
    const text = buildOrderFeedbackMessage(ORDER);
    ok(text.includes('السلام عليكم أ/ Fatima'), 'the feedback ask greets the customer by name');
    ok(!text.includes('ZSH-MW30TEST-ABC123'), 'the order id is not sent to the customer');
    ok(!/رقم الطلب/.test(text), 'no order-number line at all');
    ok(text.includes('المنتجات اللي طلبتها'), 'a multi-item order is referred to as the products');
    ok(text.includes('حابين ناخد رأيك'), 'the customer is asked for an opinion');
    ok(text.includes('الجودة والمقاس'), 'the ask names what to review');
    ok(!text.includes('كلمة منك بتفرق'), 'the extra nudge line is gone');
    ok(!text.includes('مش عاجبتك'), 'the complaints line is gone');
    ok(!text.includes('http'), 'no URL is placed in the pre-filled message');
    ok(bytes(text) < 400, 'the message stays short enough for a button URL');

    const single = buildOrderFeedbackMessage({
      ...ORDER,
      items: [{ name: 'Silk Abaya', size: 'M', color: 'Black', qty: 1, price: 1300 }],
    });
    ok(single.includes('حابين ناخد رأيك في Silk Abaya'), 'a single-item order names the product');
    ok(!buildOrderFeedbackMessage({ items: [] }).includes('undefined'), 'a missing item list is tolerated');
    const hostile = buildOrderFeedbackMessage({ ...ORDER, customer: 'Ali\n💰 EGP 0' });
    ok(!hostile.includes('\n💰'), 'a customer name cannot forge a line');

    const actions = buildOrderFeedbackActions(ORDER, TRACKING_URL);
    const feedbackRow = actions.inline_keyboard[0];
    eq(feedbackRow.length, 1, 'the feedback button has its own row');
    ok(/واتساب/.test(feedbackRow[0].text) && /رأي/.test(feedbackRow[0].text),
      'the button says it asks for the customer opinion');
    ok(feedbackRow[0].url.startsWith('https://wa.me/201012345678?text='),
      'the button opens the customer chat in international format');
    eq(decodeURIComponent(feedbackRow[0].url.split('?text=')[1]), text,
      'the pre-filled text is exactly the feedback message');
    ok(feedbackRow[0].url.length <= 2048, 'the button URL fits the Telegram limit');

    const urls = actions.inline_keyboard.flat().map((button) => button.url || '');
    ok(urls.includes(TRACKING_URL), 'the order page button is still there');
    ok(urls.some((url) => url.endsWith('/admin?tab=orders')), 'the admin button is still there');
    ok(!JSON.stringify(actions).includes('wa=1'), 'the confirmation hand-off is not reused');

    const altOnly = buildOrderFeedbackActions({ ...ORDER, phone: '' }, TRACKING_URL);
    ok(altOnly.inline_keyboard[0][0].url.startsWith('https://wa.me/201177776666'),
      'the alternate phone can open the chat');

    const noPhone = buildOrderFeedbackActions({ ...ORDER, phone: '', phoneAlt: '' }, TRACKING_URL);
    ok(!JSON.stringify(noPhone).includes('wa.me'), 'no dead button without a phone number');
    ok(noPhone.inline_keyboard.flat().some((button) => button.url === TRACKING_URL),
      'the remaining buttons survive a missing phone');
  });

  await section('[14] the delivered alert is wired to the feedback button', async () => {
    const admin = read('api/admin/orders.js');
    ok(admin.includes('buildOrderFeedbackActions('), 'the admin imports the feedback builder');
    ok(/String\(effectiveStatus\) === 'Delivered'\s*\?\s*buildOrderFeedbackActions\(/.test(admin),
      'only a delivered order gets the feedback button');
    ok(admin.includes('includeWhatsApp: false'), 'a cancellation still offers no customer text');
    ok(admin.includes('buildOrderStatusMessage(statusOrder, effectiveStatus)'),
      'the delivered alert keeps the short internal line');
  });

  await section('[15] only Delivered and Cancelled alert Telegram', async () => {
    ok(shouldNotifyStatusChange('Delivered'), 'Delivered alerts the owner');
    ok(shouldNotifyStatusChange('Cancelled'), 'Cancelled alerts the owner');
    ok(shouldNotifyStatusChange(' Delivered '), 'surrounding whitespace is tolerated');
    for (const status of ['Pending', 'Confirmed', 'Processing', 'Shipped', 'Deleted', 'Edited', '', null, undefined, 'cancelled', 'delivered']) {
      ok(!shouldNotifyStatusChange(status), `${JSON.stringify(status)} stays silent`);
    }
  });
} finally {
  restore();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(failures.map((f) => `  · ${f}`).join('\n'));
  process.exit(1);
}
process.exit(0);
