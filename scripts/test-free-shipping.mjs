/**
 * Free-shipping threshold (EGP 2,500).
 *
 *   node scripts/test-free-shipping.mjs
 *
 * The storefront draws a progress bar, but the charge itself is recomputed on
 * the server from the same threshold. This suite proves the two copies of the
 * rule agree, that every server call site passes the subtotal (otherwise the
 * bar would promise free shipping the order never gets), and that the UI wiring
 * exists on the home, product, bag and checkout surfaces.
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

const THRESHOLD = 2500;

console.log('[1] server rule (api/_lib.js)');
const lib = require('../api/_lib.js');
eq(lib.FREE_SHIPPING_THRESHOLD, THRESHOLD, 'server threshold is EGP 2,500');
eq(lib.getShippingCost('Cairo', THRESHOLD - 1), 65, 'Cairo just below the threshold pays 65');
eq(lib.getShippingCost('Cairo', THRESHOLD), 0, 'Cairo at the threshold ships free');
eq(lib.getShippingCost('Aswan', THRESHOLD - 1), 100, 'Aswan just below the threshold pays 100');
eq(lib.getShippingCost('Aswan', THRESHOLD), 0, 'Aswan at the threshold ships free');
eq(lib.getShippingCost('Cairo', THRESHOLD + 5000), 0, 'well above the threshold stays free');
eq(lib.getShippingCost('Cairo', '2500'), 0, 'numeric strings are coerced');
eq(lib.getShippingCost('', THRESHOLD), 0, 'no city still means no shipping figure');
eq(lib.getShippingCost('Cairo'), 65, 'legacy call without a subtotal keeps the zone price');
eq(lib.getShippingCost('Aswan'), 100, 'legacy remote call keeps the zone price');

console.log('[2] client rule (src/lib/egyptCities.js)');
const client = await import('../src/lib/egyptCities.js');
eq(client.FREE_SHIPPING_THRESHOLD, THRESHOLD, 'client threshold is EGP 2,500');
eq(client.getShippingCost('Cairo', THRESHOLD - 1), 65, 'client: Cairo below the threshold pays 65');
eq(client.getShippingCost('Cairo', THRESHOLD), 0, 'client: Cairo at the threshold ships free');
eq(client.getShippingCost('Matrouh', THRESHOLD - 1), 100, 'client: Matrouh below the threshold pays 100');
eq(client.getShippingCost('Matrouh', THRESHOLD), 0, 'client: Matrouh at the threshold ships free');
eq(client.getShippingCost('Cairo'), 65, 'client: legacy call keeps the zone price');

console.log('[3] server call sites pass the subtotal');
const ordersSrc = read('api/orders.js');
const adminOrdersSrc = read('api/admin/orders.js');
const libSrc = read('api/_lib.js');
const callSite = /getShippingCost\(\s*customer\.city\s*,\s*subtotal\s*\)/g;
eq((ordersSrc.match(callSite) || []).length >= 2, true, 'api/orders.js passes subtotal on both pricing paths');
ok(/getShippingCost\(\s*dupOrder\.city\s*,\s*dupOrder\.subtotal\s*\)/.test(ordersSrc),
  'idempotent duplicate replay passes the stored subtotal');
ok(/getShippingCost\(\s*validated\.customer\.city\s*,\s*subtotal\s*\)/.test(adminOrdersSrc),
  'admin order edit passes the recomputed subtotal');
ok(/getShippingCost\(\s*order\.city\s*,\s*subtotal\s*\)/.test(libSrc),
  'Telegram/WhatsApp confirmation derives shipping from the subtotal');
ok(/getShippingCost\(\s*before\.city\s*,\s*before\.subtotal\s*\)/.test(libSrc)
  && /getShippingCost\(\s*after\.city\s*,\s*after\.subtotal\s*\)/.test(libSrc),
  'order-edit diff derives both shipping figures from their subtotals');

console.log('[4] storefront wiring');
const home = read('src/pages/HomePage.js');
const product = read('src/pages/ProductPage.js');
const cart = read('src/pages/CartPage.js');
const drawer = read('src/components/shop/CartDrawer.js');
const bar = read('src/components/shop/FreeShippingBar.js');

ok(/FreeShippingBar/.test(home) && /<FreeShippingBar subtotal=\{cartSubtotal\(\)\}/.test(home),
  'home page renders the bar from the live bag subtotal');
ok(/FreeShippingBar/.test(product) && /<FreeShippingBar subtotal=\{cartSubtotal\(\)\}/.test(product),
  'product page renders the bar and updates after an add');
ok(/<FreeShippingBar subtotal=\{subtotal\}/.test(cart), 'bag/checkout renders the bar from the computed subtotal');
ok((cart.match(/<FreeShippingBar subtotal=\{subtotal\}/g) || []).length === 2,
  'the bar appears in both the bag summary and the checkout summary');
ok(/away from free shipping\.`/.test(product), 'the add-to-bag toast reports how much is left to free shipping');
ok(/FREE_SHIPPING_THRESHOLD - \(cartSubtotal\(\) \?\? 0\)/.test(product),
  'the toast computes the remainder from the live bag subtotal');
ok(/'Select city' : shippingCost === 0 \? 'Free'/.test(cart), 'checkout shows Free (not EGP 0) once shipping is waived');
ok(/<FreeShippingBar subtotal=\{cartSubtotal\(\)\} variant="compact"/.test(drawer),
  'mini bag drawer shows the compact bar');
ok(/FREE_SHIPPING_THRESHOLD/.test(bar) && /role="progressbar"/.test(bar) && /aria-live="polite"/.test(bar),
  'bar is a real progressbar with a polite live region');
ok(/Math\.min\(99/.test(bar), 'a locked bar never reads as 100% before the threshold');

console.log('[5] admin save cursor');
ok(/cursor: savingProduct \? 'default' : 'pointer'/.test(read('src/pages/AdminApp.js')),
  'product save never swaps the cursor to a spinner or the blocked circle');
ok(!/savingProduct \? 'wait'/.test(read('src/pages/AdminApp.js')),
  'no wait/spinner cursor inside the product editor');
ok(!/savingProduct \? 'progress'/.test(read('src/pages/AdminApp.js')),
  'no progress/spinner cursor on the save button');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
