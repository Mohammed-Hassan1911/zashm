/**
 * Google Analytics must never receive an order-tracking credential or a URL
 * from a private route. Loads src/lib/ga.js in a VM with a stubbed import.meta.env.
 *
 *   node scripts/test-analytics-sanitization.mjs
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../src/lib/ga.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(condition, label, detail = '') {
  if (condition) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}
function eq(actual, expected, label) {
  ok(JSON.stringify(actual) === JSON.stringify(expected), label,
    `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

function loadGa(env, browser = {}) {
  const out = {};
  const code = src
    .replace(/import\.meta\.env\./g, '__GA_ENV__.')
    .replace(/^export\s+(function|const)\s+/gm, '$1 ')
    + '\n' + ['sanitizeAnalyticsPath', 'initGA', 'trackPageView']
      .map((name) => `module.exports.${name} = ${name};`).join('\n');
  const sandbox = {
    moduleCtx: { exports: out },
    __GA_ENV__: env,
    URL, URLSearchParams, Date, encodeURIComponent, console,
    ...browser,
  };
  vm.runInNewContext(`(function(module, __GA_ENV__){ ${code} })(moduleCtx, __GA_ENV__);`, sandbox);
  return out;
}

const ORIGIN = 'https://zashm.za-shm.workers.dev';
const ENV = { VITE_GA_ID: 'G-TEST', REACT_APP_GA_ID: '' };
const ga = loadGa(ENV);
const noGa = loadGa({ VITE_GA_ID: '', REACT_APP_GA_ID: '' });

console.log('\n[1] path sanitizer');
{
  eq(ga.sanitizeAnalyticsPath('/shop?utm_source=news&tk=secret&track=ZSH-1&wa=1', ORIGIN),
    '/shop?utm_source=news', 'all sensitive analytics params are stripped');
  eq(ga.sanitizeAnalyticsPath('/product/42?color=red&tk=secret', ORIGIN),
    '/product/42', 'non-attribution query data and tokens are dropped');
  eq(ga.sanitizeAnalyticsPath('/shop?email=a@example.com&phone=01000000000', ORIGIN),
    '/shop', 'PII-shaped query values are not forwarded to analytics');
  eq(ga.sanitizeAnalyticsPath('/shop?utm_source=summer+sale&utm_term=<script>', ORIGIN),
    '/shop?utm_source=summer+sale', 'unsafe attribution values are dropped');
  eq(ga.sanitizeAnalyticsPath('/shop/#section', ORIGIN), '/shop',
    'fragments and trailing slashes are normalised');
  for (const path of ['/track', '/track/order?tk=secret', '/admin/users', '/cart', '/checkout', '/wishlist']) {
    eq(ga.sanitizeAnalyticsPath(path, ORIGIN), null, `${path} is excluded from analytics`);
  }
  eq(ga.sanitizeAnalyticsPath('//evil.example/shop', ORIGIN), null, 'protocol-relative off-site URL is rejected');
  eq(ga.sanitizeAnalyticsPath('https://evil.example/shop', ORIGIN), null, 'absolute off-site URL is rejected');
  eq(ga.sanitizeAnalyticsPath('shop', ORIGIN), null, 'non-absolute path is rejected');
  eq(ga.sanitizeAnalyticsPath(null, ORIGIN), null, 'non-string input is rejected');
  eq(ga.sanitizeAnalyticsPath('/shop', 'not a url'), null, 'an invalid origin fails closed');
  ok(/send_page_view:\s*false/.test(src), 'gtag automatic page_view is disabled in source');
}

console.log('\n[2] initGA bootstrap');
{
  const appended = [];
  const fakeWindow = { location: { origin: ORIGIN } };
  const fakeDocument = {
    head: { appendChild: (node) => appended.push(node) },
    createElement: () => ({}),
  };
  const liveGa = loadGa(ENV, { window: fakeWindow, document: fakeDocument });
  liveGa.initGA();
  eq(fakeWindow.dataLayer[0][0], 'js', 'gtag js command is first');
  eq(Array.from(fakeWindow.dataLayer[1]), ['config', 'G-TEST', { send_page_view: false }],
    'config never asks gtag to send the raw URL');
  eq(appended.length, 1, 'the gtag script is injected exactly once');
  ok(String(appended[0].src).includes('id=G-TEST'), 'the configured measurement id is used');
  liveGa.initGA();
  eq(appended.length, 1, 'repeated init does not inject a second script');
  loadGa({ VITE_GA_ID: '', REACT_APP_GA_ID: '' }, {
    window: { location: { origin: ORIGIN } }, document: fakeDocument,
  }).initGA();
  ok(true, 'initGA without a measurement id is a safe no-op');
}

console.log('\n[3] explicit page_view events');
{
  const events = [];
  const fakeWindow = {
    location: { origin: ORIGIN },
    gtag: (...args) => events.push(args),
  };
  const liveGa = loadGa(ENV, { window: fakeWindow });
  liveGa.trackPageView('/track?track=ZSH-1&tk=full-access-token', 'Track');
  eq(events.length, 0, 'a tracking deep link emits no page_view');
  liveGa.trackPageView('/admin/orders', 'Admin');
  eq(events.length, 0, 'a private admin route emits no page_view');
  liveGa.trackPageView('/shop?tk=secret&utm_source=news', 'Shop — ZASHM');
  eq(events.length, 1, 'a public route emits exactly one page_view');
  eq(events[0][2].page_path, '/shop?utm_source=news', 'the event path has no token');
  eq(events[0][2].page_location, `${ORIGIN}/shop?utm_source=news`, 'the event location has no token');
  liveGa.trackPageView('/shop?email=a@example.com&phone=01000000000', 'Shop');
  eq(events.length, 2, 'a PII-shaped URL still emits a clean page_view');
  eq(events[1][2].page_path, '/shop', 'the PII-shaped query is stripped before gtag');
  ok(!JSON.stringify(events).includes('a@example.com') &&
     !JSON.stringify(events).includes('01000000000'), 'no email or phone reaches gtag');
  loadGa(ENV, { window: { location: { origin: ORIGIN } } }).trackPageView('/shop', 'Shop');
  ok(true, 'trackPageView without gtag is a safe no-op');
  noGa.trackPageView('/shop', 'Shop');
  ok(true, 'trackPageView without a measurement id is a safe no-op');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
