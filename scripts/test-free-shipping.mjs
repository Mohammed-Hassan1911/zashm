/**
 * Free-shipping threshold (EGP 2,500).
 *
 *   node scripts/test-free-shipping.mjs
 *
 * The storefront draws a progress bar and a home-page ticker, but the charge
 * itself is recomputed on the server from the same threshold. This suite proves
 * the two copies of the rule agree, that every server call site passes the
 * subtotal (otherwise the bar would promise free shipping the order never
 * gets), and that the UI wiring exists on the home, bag and checkout surfaces.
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
eq(lib.FREE_SHIPPING_THRESHOLD, THRESHOLD, 'server threshold is 2,500 EGP');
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
eq(client.FREE_SHIPPING_THRESHOLD, THRESHOLD, 'client threshold is 2,500 EGP');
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
ok(/getShippingCost\(\s*city\s*,\s*Number\.isFinite\(subtotal\)\s*\?\s*subtotal\s*:\s*0\s*\)/.test(libSrc),
  'Telegram/WhatsApp confirmation falls back to the city table only without usable totals');
ok(/total - subtotal \+ discount/.test(libSrc),
  'the confirmation reads the fee back from the stored totals');
ok(/getShippingCost\(\s*before\.city\s*,\s*before\.subtotal\s*\)/.test(libSrc)
  && /getShippingCost\(\s*after\.city\s*,\s*after\.subtotal\s*\)/.test(libSrc),
  'order-edit diff derives both shipping figures from their subtotals');

console.log('[4] storefront wiring');
const home = read('src/pages/HomePage.js');
const header = read('src/components/shop/Header.js');
const product = read('src/pages/ProductPage.js');
const cart = read('src/pages/CartPage.js');
const drawer = read('src/components/shop/CartDrawer.js');
const track = read('src/pages/TrackOrder.js');
const bar = read('src/components/shop/FreeShippingBar.js');
const marquee = read('src/components/shop/FreeShippingMarquee.js');
const css = read('src/index.css');
const cssSource = read('scripts/lib/css-original.css');

ok(/FreeShippingMarquee/.test(header) && /<FreeShippingMarquee \/>/.test(header),
  'the ticker lives in the header');
ok(/currentPage === 'home' && \(\s*<div[^>]*>\s*<FreeShippingMarquee \/>/.test(header),
  'the ticker only renders on the home page, above the nav row');
ok(!/FreeShippingMarquee/.test(home) && /<Header \/>/.test(read('src/App.js')),
  'the home page does not render a second copy of the ticker');
ok(!/FreeShippingBar/.test(home), 'home page no longer renders the big progress card');
ok(/FREE_SHIPPING_THRESHOLD/.test(marquee),
  'the ticker reads the threshold instead of hard-coding 2,500');
ok(/<span className="zashm-fs-brand-word">ZASHM<\/span>/.test(marquee),
  'each offer is followed by a ZASHM brand mark, not a generic star');
ok(/\.zashm-fs-brand-word[\s\S]{0,220}?font-family: var\(--font-display\)/.test(css)
  && /\.zashm-fs-brand-line::after/.test(css),
  'the brand break uses the display serif and diamond-tipped hairlines');
ok(!/zashm-fs-star/.test(marquee) && !/zashm-fs-star/.test(css),
  'the old star separator is gone');
ok(/aria-hidden="true"/.test(marquee) && /className="sr-only"/.test(marquee),
  'the moving copies are decorative and one static sentence stays for screen readers');
ok(!/<style[\s>]/.test(marquee) && !/<style[\s>]/.test(drawer),
  'ticker and bag styles ship in the external sheet, not an inline <style> the CSP would block');
ok(/\.zashm-fs-marquee \{/.test(cssSource) && /\.zashm-fs-marquee \{/.test(css),
  'the ticker styles are in the checksummed CSS source and the generated sheet');
ok(/\.zashm-fs-group \{[\s\S]*?padding: 6px 0;/.test(cssSource)
  && /\.zashm-fs-group \{[\s\S]*?padding: 6px 0;/.test(css),
  'the moving strip is a slim 6px band, not a second header row');
ok(/\.zashm-fs-item \{[\s\S]*?font-size: clamp\(9\.5px, 0\.62vw, 10\.5px\);/.test(cssSource)
  && /\.zashm-fs-item \{[\s\S]*?font-size: clamp\(9\.5px, 0\.62vw, 10\.5px\);/.test(css),
  'the ticker copy stays a small caption at every width');
ok(/\.zashm-fs-brand-word \{[\s\S]*?font-size: 10\.5px;/.test(cssSource)
  && /\.zashm-fs-brand-word \{[\s\S]*?font-size: 10\.5px;/.test(css),
  'the ZASHM brand mark shrinks with the strip');
ok(/prefers-reduced-motion: reduce[\s\S]*?\.zashm-fs-group \{[\s\S]*?padding: 7px 12px;/.test(css),
  'the static reduced-motion fallback is just as slim');
ok(/prefers-reduced-motion: reduce/.test(css) && /animation: none/.test(css),
  'the ticker stops moving when reduced motion is requested');
ok(/\.zashm-fs-group \.zashm-fs-brand \{ display: none; \}/.test(css),
  'the static fallback hides the decorative brand marks');
ok(/@keyframes zashm-fs-scroll/.test(css) && /translate3d\(-50%/.test(css),
  'the ticker loops by exactly one duplicate group, without a seam');
ok(!/FreeShippingBar/.test(product), 'product page no longer renders the bar');
ok(/away from free shipping\.`/.test(product), 'the add-to-bag toast still reports how much is left to free shipping');
ok(/FREE_SHIPPING_THRESHOLD - \(cartSubtotal\(\) \?\? 0\)/.test(product),
  'the toast computes the remainder from the live bag subtotal');
ok((cart.match(/<FreeShippingBar subtotal=\{subtotal\}/g) || []).length === 2,
  'the bar still appears once in the bag and once in checkout');
ok(/<FreeShippingBar subtotal=\{subtotal\} variant="compact"/.test(cart),
  'the bag/checkout bar uses the smaller compact layout');
ok((() => {
  const linesAt = cart.indexOf('<div className="bag-lines">');
  const barAt = cart.indexOf('<FreeShippingBar subtotal={subtotal}', linesAt);
  const headAt = cart.indexOf('<div className="bag-lines-head">', linesAt);
  const summaryAt = cart.indexOf('<aside className="bag-summary"');
  const summaryEnd = cart.indexOf('</aside>', summaryAt);
  return linesAt >= 0 && barAt > linesAt && headAt > barAt
    && summaryEnd > summaryAt
    && !/FreeShippingBar/.test(cart.slice(summaryAt, summaryEnd));
})(), 'the bag bar sits at the top of the items, not inside the order summary');
ok(/const tight = compact && isPhone;/.test(bar)
  && /\(max-width: 768px\)/.test(bar)
  && /!tight && \(/.test(bar),
  'on a phone the compact bar drops its second line and shrinks further');
ok(/padding: tight \? '6px 9px'/.test(bar) && /height: tight \? 3/.test(bar),
  'the phone bag bar is smaller than the compact desktop one');
ok(/'Select city' : shippingCost === 0 \? 'Free'/.test(cart), 'checkout shows Free (not EGP 0) once shipping is waived');
ok(/<FreeShippingBar subtotal=\{cartSubtotal\(\)\} variant="compact"/.test(drawer),
  'mini bag drawer shows the compact bar');
ok((() => {
  const barAt = drawer.indexOf('<FreeShippingBar');
  const bodyAt = drawer.indexOf('className="cart-drawer-body"');
  const footAt = drawer.indexOf('className="cart-drawer-foot"');
  return barAt >= 0 && bodyAt > barAt && footAt > bodyAt
    && !/FreeShippingBar/.test(drawer.slice(footAt));
})(), 'the mini bag bar sits above the items, not in the footer');
ok(/FREE_SHIPPING_THRESHOLD/.test(bar) && /role="progressbar"/.test(bar) && /aria-live="polite"/.test(bar),
  'bar is a real progressbar with a polite live region');
ok(/Math\.min\(99/.test(bar), 'a locked bar never reads as 100% before the threshold');
ok(/@media \(max-width: 768px\) \{[\s\S]{0,700}?\.bag-shell \{ padding-left: 24px; padding-right: 24px; \}/.test(cssSource)
  && /\.bag-line-price \{ font-size: 16px; margin-left: auto; \}/.test(cssSource)
  && /\.bag-line-foot \{ gap: 8px; \}/.test(cssSource)
  && /\.bag-qty span \{ min-width: 24px; \}/.test(cssSource),
  'phones inset the bag a little more, enlarge the line price and keep it on the quantity row');
ok(/\.bag-shell \{ padding-left: 24px; padding-right: 24px; \}/.test(css)
  && /\.bag-line-price \{ font-size: 16px; margin-left: auto; \}/.test(css),
  'the phone bag rules reach the generated stylesheet');
ok(/@media \(max-width: 768px\) \{[\s\S]{0,400}?\.cart-drawer \{ width: clamp\(276px, 79vw, 330px\) !important; \}/.test(cssSource)
  && /\.cart-drawer-price \{ font-size: 16px; \}/.test(cssSource)
  && !/\.cart-drawer-price \{ font-size: 12px; \}/.test(cssSource),
  'the phone Shopping Bag panel is a compact side sheet and its piece price is 16px');
ok(/\.cart-drawer \{ width: clamp\(276px, 79vw, 330px\) !important; \}/.test(css)
  && /\.cart-drawer-price \{ font-size: 16px; \}/.test(css),
  'the phone Shopping Bag rules reach the generated stylesheet');
ok(/const freeShipping = hasShippingTotals && shippingAmount === 0;/.test(track)
  && /\{hasShippingTotals && \(/.test(track)
  && /<span className="track-free-shipping">Free shipping<\/span>/.test(track),
  'the tracking page names free shipping instead of hiding the row');
ok(/\.track-free-shipping,/.test(cssSource) && /color: var\(--gold\)/.test(cssSource.slice(cssSource.indexOf('.track-free-shipping,'), cssSource.indexOf('.track-free-shipping,') + 140)),
  'the free-shipping line is styled as a benefit in the brand gold');
ok(/\{Number\(success\.shippingCost \|\| 0\) > 0 \? \(/.test(cart)
  && /<span className="is-free-shipping">\{'Free shipping'\}<\/span>/.test(cart),
  'the order confirmation invoice names free shipping instead of hiding the row');
ok(/\.order-invoice-totals \.is-free-shipping \{ color: var\(--gold\); font-weight: 600; \}/.test(cssSource),
  'the confirmation free-shipping line is gold too');
ok(/• الشحن: مجاني/.test(read('api/_lib.js'))
  && /else if \(split\.freeShipping\) \{/.test(read('api/_lib.js'))
  && /subtotal >= FREE_SHIPPING_THRESHOLD/.test(read('api/_lib.js')),
  'the Telegram confirmation names free shipping only when the split says it is free');
ok(/padding: tight \? '6px 9px' : compact \? '8px 10px' : '14px 16px'/.test(bar)
  && /fontSize: compact \? 9 : 11/.test(bar),
  'compact bar is visibly smaller than the page version');

console.log('[5] admin save cursor');
ok(/cursor: savingProduct \? 'default' : 'pointer'/.test(read('src/pages/AdminApp.js')),
  'product save never swaps the cursor to a spinner or the blocked circle');
ok(!/savingProduct \? 'wait'/.test(read('src/pages/AdminApp.js')),
  'no wait/spinner cursor inside the product editor');
ok(!/savingProduct \? 'progress'/.test(read('src/pages/AdminApp.js')),
  'no progress/spinner cursor on the save button');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
