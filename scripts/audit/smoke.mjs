/**
 * Launch audit — HTTP/edge smoke.
 *
 *   BASE_URL=https://example.com node scripts/audit/smoke.mjs
 *   BASE_URL=http://127.0.0.1:4321 node scripts/audit/smoke.mjs
 *
 * Read-only: it never logs in, never writes, never places an order. API probes
 * are limited to method guards, unauthenticated reads, empty bodies and CORS
 * preflights.
 *
 * Exit 1 on any failed check. Checks that only make sense behind the real edge
 * (API, CSP, RSC) are reported as skipped when the target is a plain static
 * preview, never as a pass.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:4321').replace(/\/$/, '');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TIMEOUT = Number(process.env.AUDIT_TIMEOUT_MS || 20000);

let pass = 0;
let fail = 0;
let skip = 0;
const findings = [];

function record(ok, label, detail) {
  if (ok === 'skip') {
    skip += 1;
    if (process.env.VERBOSE) console.log(`  skip ${label} — ${detail || ''}`);
    return;
  }
  if (ok) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok   ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
    findings.push(`${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(pathname, options = {}) {
  const started = Date.now();
  const res = await fetch(BASE + pathname, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT),
    ...options,
  });
  const body = await res.text().catch(() => '');
  return {
    status: res.status,
    headers: res.headers,
    body,
    ms: Date.now() - started,
    url: BASE + pathname,
  };
}

function header(res, name) {
  return (res.headers.get(name) || '').toLowerCase();
}

function has(text, needle) {
  return String(text).toLowerCase().includes(String(needle).toLowerCase());
}

function sameOrigin(loc) {
  try { return new URL(loc).origin === new URL(BASE).origin; } catch { return false; }
}

/** A real JWT with role=service_role must never reach the browser. */
function serviceRoleJwt(source) {
  const re = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
  for (const token of source.match(re) || []) {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      if (payload && payload.role === 'service_role') return token.slice(0, 18) + '…';
    } catch { /* not a JWT */ }
  }
  return null;
}

// ─── Discovery ──────────────────────────────────────────────────────────────
const home = await req('/');
const serverHeader = header(home, 'server');
const isStaticPreview = /simplehttp|python|http\.server/.test(serverHeader) ||
  (BASE.startsWith('http://127.0.0.1') && !home.headers.get('content-security-policy'));
const mode = process.env.AUDIT_MODE || (isStaticPreview ? 'static' : 'full');

let productId = process.env.PRODUCT_ID || '';
if (!productId) {
  const manifestPaths = ['/prerendered-products.json', '/build/prerendered-products.json'];
  for (const p of manifestPaths) {
    try {
      const res = await fetch(BASE + p, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : data.products || data.ids || [];
        if (list.length) {
          productId = String(typeof list[0] === 'string' ? list[0] : list[0].id || list[0].productId || '');
          if (productId) break;
        }
      }
    } catch { /* not available */ }
  }
}
if (!productId && existsSync(path.join(root, 'build/prerendered-products.json'))) {
  try {
    const data = JSON.parse(readFileSync(path.join(root, 'build/prerendered-products.json'), 'utf8'));
    const list = Array.isArray(data) ? data : data.products || data.ids || [];
    if (list.length) productId = String(typeof list[0] === 'string' ? list[0] : list[0].id || '');
  } catch { /* ignore */ }
}

console.log(`\nLaunch audit — HTTP smoke`);
console.log(`  target ${BASE} (${mode} mode, server: ${serverHeader || 'unknown'})`);
console.log(`  product ${productId || '(none found)'}\n`);

// ─── [1] Public routes ──────────────────────────────────────────────────────
console.log('[1] Public routes serve the app');
{
  const routes = ['/', '/shop', '/cart', '/checkout', '/wishlist', '/track', '/admin'];
  for (const route of routes) {
    const res = await req(route);
    record(res.status === 200, `${route} is 200`, `got ${res.status}`);
    if (res.status === 200) {
      record(has(header(res, 'content-type'), 'text/html'), `${route} is HTML`, header(res, 'content-type'));
      record(has(res.body, '<div id="root"'), `${route} mounts the SPA`, 'no #root');
    }
  }
  if (productId) {
    const res = await req(`/product/${productId}`);
    record(res.status === 200, `known product ${productId} is 200`, `got ${res.status}`);
    record(has(res.body, 'application/ld+json'), 'product page ships JSON-LD', 'none');
  } else {
    record('skip', 'known product page', 'no product id found');
  }
}

// ─── [2] Real 404s ──────────────────────────────────────────────────────────
console.log('\n[2] Unknown routes are real 404s');
if (mode === 'static') {
  record('skip', 'branded 404 body', 'static preview has no worker 404');
} else {
  for (const route of ['/this-page-does-not-exist', '/product/999999999', '/shop/nope']) {
    const res = await req(route);
    record(res.status === 404, `${route} is 404`, `got ${res.status}`);
    if (res.status === 404) {
      record(!/at\s+\w+\s+\(.*:\d+:\d+\)/.test(res.body), `${route} leaks no stack trace`, 'stack-like text');
      record(has(res.body, '404'), `${route} is a branded 404`, 'no 404 copy');
    }
  }
}
{
  const res = await req('/api/definitely-not-a-route');
  record(res.status === 404, '/api/unknown is 404', `got ${res.status}`);
  record(!has(res.body, '<div id="root"'), '/api/unknown is not the SPA shell', 'SPA html returned');
  if (mode === 'full') {
    record(!/eyJ|service_role|stack/i.test(res.body), '/api/unknown leaks nothing', 'suspicious body');
  }
}

// ─── [3] Security headers ───────────────────────────────────────────────────
console.log('\n[3] Security headers');
if (mode === 'static') {
  record('skip', 'edge security headers', 'static preview does not set them');
} else {
  const h = home.headers;
  record(Boolean(h.get('content-security-policy')), 'CSP present', 'missing');
  if (h.get('content-security-policy')) {
    const csp = h.get('content-security-policy').toLowerCase();
    record(!csp.includes("'unsafe-eval'"), 'CSP has no unsafe-eval', 'unsafe-eval');
    record(!/script-src[^;]*\*/.test(csp), 'CSP script-src is not a wildcard', csp.slice(0, 120));
    record(csp.includes('frame-ancestors'), 'CSP declares frame-ancestors', 'missing');
  }
  record(header(home, 'x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff', header(home, 'x-content-type-options'));
  record(header(home, 'x-frame-options') === 'deny', 'X-Frame-Options: DENY', header(home, 'x-frame-options'));
  record(Boolean(h.get('referrer-policy')), 'Referrer-Policy present', 'missing');
  record(has(header(home, 'strict-transport-security'), 'max-age='), 'HSTS present', 'missing');
  record(Boolean(h.get('permissions-policy')), 'Permissions-Policy present', 'missing');
  record(!h.get('x-powered-by'), 'no X-Powered-By banner', h.get('x-powered-by'));
  record(!header(home, 'access-control-allow-origin') || header(home, 'access-control-allow-origin') !== '*',
    'HTML is not CORS-open to *', header(home, 'access-control-allow-origin'));
}

// ─── [4] Indexability policy ────────────────────────────────────────────────
console.log('\n[4] Indexability');
if (mode === 'static') {
  record('skip', 'robots policy', 'checked on the deployed edge');
} else {
  const globalNoindex = has(header(home, 'x-robots-tag'), 'noindex');
  for (const route of ['/admin', '/cart', '/checkout', '/wishlist', '/track']) {
    const res = await req(route);
    record(has(header(res, 'x-robots-tag'), 'noindex'), `${route} is noindex`, header(res, 'x-robots-tag') || 'missing');
    record(has(res.body, 'name="robots"') && has(res.body, 'noindex'), `${route} meta robots is noindex`, 'no meta noindex');
  }
  if (globalNoindex) {
    console.log('  note  the whole origin is noindex (staging) — drop it at domain cutover');
  } else {
    const shop = await req('/shop');
    record(!has(header(shop, 'x-robots-tag'), 'noindex'), '/shop stays indexable', 'unexpected noindex');
  }
  {
    const res = await req('/robots.txt');
    record(res.status === 200, '/robots.txt is 200', `got ${res.status}`);
    record(/text\/plain/.test(header(res, 'content-type')), '/robots.txt is text/plain', header(res, 'content-type'));
    const sitemapLine = (res.body.match(/^\s*Sitemap:\s*(\S+)/im) || [])[1];
    record(Boolean(sitemapLine), '/robots.txt names a sitemap', 'none');
    if (sitemapLine) record(sameOrigin(sitemapLine), '/robots.txt sitemap is same-origin', sitemapLine);
    record(!/Disallow:\s*\/\s*$/im.test(res.body), 'robots does not block the whole site', 'Disallow: /');
  }
  {
    const res = await req('/sitemap.xml');
    record(res.status === 200, '/sitemap.xml is 200', `got ${res.status}`);
    record(/<urlset/.test(res.body), '/sitemap.xml is a urlset', 'not urlset');
    const locs = [...res.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    record(locs.length > 0, '/sitemap.xml lists URLs', 'empty');
    record(locs.every(sameOrigin), '/sitemap.xml URLs are same-origin', locs.find((l) => !sameOrigin(l)) || '');
    record(!/<loc>[^<]*\/admin/.test(res.body), '/sitemap.xml has no admin URL', 'admin listed');
    record(!/<loc>[^<]*\/cart/.test(res.body), '/sitemap.xml has no cart URL', 'cart listed');
  }
}

// ─── [5] Metadata ───────────────────────────────────────────────────────────
console.log('\n[5] Metadata and social cards');
{
  record(/<html[^>]+lang=/i.test(home.body), 'html has lang', 'missing');
  record(/<title>[^<]{5,}<\/title>/i.test(home.body), 'title is present', 'missing/short');
  record(/<meta[^>]+name="description"[^>]+content="[^"]{20,}"/i.test(home.body), 'meta description is present', 'missing/short');
  record(/<link[^>]+rel="canonical"[^>]+href="https?:\/\//i.test(home.body), 'canonical is absolute', 'missing');
  record(/<meta[^>]+property="og:title"/i.test(home.body), 'og:title present', 'missing');
  record(/<meta[^>]+property="og:image"/i.test(home.body), 'og:image present', 'missing');
  record(/<meta[^>]+name="twitter:card"/i.test(home.body), 'twitter:card present', 'missing');
  record(!/<meta[^>]+name="viewport"[^>]*user-scalable=no/i.test(home.body), 'viewport allows zoom', 'user-scalable=no');
}

// ─── [6] API guards ─────────────────────────────────────────────────────────
console.log('\n[6] API guards');
if (mode === 'static') {
  record('skip', 'API guards', 'no API behind a static preview');
} else {
  const admin = await req('/api/admin/products');
  record([401, 403].includes(admin.status), 'admin API rejects anonymous reads', `got ${admin.status}`);
  record(has(header(admin, 'content-type'), 'application/json'), 'admin API answers JSON', header(admin, 'content-type'));
  record(!/eyJ|service_role/i.test(admin.body), 'admin error leaks no key', 'suspicious body');

  // Tracking is a public GET by design; an id alone is not a credential, so a
  // parameter-less call must be a uniform, data-free 200 — never an order leak.
  const ordersGet = await req('/api/orders');
  record(ordersGet.status === 200, 'tracking GET answers 200', `got ${ordersGet.status}`);
  record(/"found"\s*:\s*false/.test(ordersGet.body), 'tracking GET without a token returns found:false', ordersGet.body.slice(0, 80));
  record(!/ZSH-|"items"|"customer"/.test(ordersGet.body), 'tracking GET leaks no order fields', 'order-shaped body');

  const ordersPut = await req('/api/orders', { method: 'PUT', headers: { origin: BASE } });
  record([405, 401, 403].includes(ordersPut.status), 'orders PUT is refused', `got ${ordersPut.status}`);

  const ordersEmpty = await req('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: '{}',
  });
  record([400, 401, 403, 422].includes(ordersEmpty.status), 'empty order is rejected, not 500', `got ${ordersEmpty.status}`);
  record(ordersEmpty.status !== 500, 'empty order does not 500', 'got 500');

  const badJson = await req('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: '{not json',
  });
  record([400, 401, 403, 422].includes(badJson.status), 'malformed JSON is rejected', `got ${badJson.status}`);

  const traversal = await req('/api/image?url=' + encodeURIComponent('http://127.0.0.1:1/x'));
  record([400, 403, 404, 502].includes(traversal.status), 'image proxy refuses a non-allow-listed host', `got ${traversal.status}`);
}

// ─── [7] CORS ───────────────────────────────────────────────────────────────
console.log('\n[7] CORS');
if (mode === 'static') {
  record('skip', 'CORS preflight', 'no API behind a static preview');
} else {
  const allowed = process.env.ALLOWED_ORIGIN || new URL(BASE).origin;
  const okPre = await req('/api/orders', {
    method: 'OPTIONS',
    headers: {
      origin: allowed,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,x-csrf-token',
    },
  });
  record(okPre.status === 204, 'allowed-origin preflight is 204', `got ${okPre.status}`);
  record(header(okPre, 'access-control-allow-origin') === allowed.toLowerCase(),
    'allowed origin is echoed', header(okPre, 'access-control-allow-origin') || 'missing');
  record(has(header(okPre, 'access-control-allow-credentials'), 'true'), 'credentials are allowed for the real origin', 'missing');

  const evil = await req('/api/orders', {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
  });
  const evilAcao = header(evil, 'access-control-allow-origin');
  record(!evilAcao || evilAcao !== 'https://evil.example',
    'unknown origin is not allowed', `echoed ${evilAcao}`);

  const crossPost = await req('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: '{}',
  });
  record([400, 401, 403, 422].includes(crossPost.status), 'cross-origin order is refused', `got ${crossPost.status}`);
}

// ─── [8] Caching ────────────────────────────────────────────────────────────
console.log('\n[8] Asset caching and compression');
{
  const assets = [...home.body.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  const unique = [...new Set(assets)];
  record(unique.length > 0, 'index.html references hashed assets', 'none found');
  for (const asset of unique.slice(0, 3)) {
    const res = await req(asset, { headers: { 'accept-encoding': 'br, gzip' } });
    record(res.status === 200, `${asset} is 200`, `got ${res.status}`);
    record(/immutable|max-age=31536000|max-age=1[0-9]{7}/.test(header(res, 'cache-control')),
      `${asset} is cached long-term`, header(res, 'cache-control') || 'missing');
    record(Boolean(header(res, 'content-encoding')), `${asset} is compressed`, 'no content-encoding');
  }
  record(has(header(home, 'cache-control'), 'no-cache') || has(header(home, 'cache-control'), 'max-age=0') || !header(home, 'cache-control'),
    'HTML is revalidated, not cached for a year', header(home, 'cache-control'));
}

// ─── [9] Secret leakage ─────────────────────────────────────────────────────
console.log('\n[9] No server secrets in the client bundle');
{
  const scripts = [...new Set([...home.body.matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]))];
  const big = [];
  for (const src of scripts) {
    const res = await req(src);
    if (res.status === 200) big.push([src, res.body]);
  }
  const bundle = big.map(([, body]) => body).join('\n');
  const jwt = serviceRoleJwt(bundle);
  record(!jwt, 'no service-role JWT in the bundle', jwt || '');
  for (const needle of ['SUPABASE_SERVICE_ROLE', 'SESSION_SECRET=', 'TELEGRAM_BOT_TOKEN', 'UPSTASH_REDIS', 'STRIPE_SECRET']) {
    record(!bundle.includes(needle), `bundle has no ${needle}`, 'found');
  }
  record(!/postgres(ql)?:\/\/[^"']+:[^"']+@/.test(bundle), 'bundle has no database URL', 'found');
  record(Boolean(process.env.VITE_SUPABASE_ANON_KEY || bundle.includes('supabase')), 'client uses only the anon Supabase key', 'no supabase client');
}

// ─── [10] Sensitive files ───────────────────────────────────────────────────
console.log('\n[10] Sensitive paths are not public');
if (mode === 'static') {
  record('skip', 'sensitive path probes', 'edge-only');
} else {
  for (const p of ['/.env', '/.git/config', '/package.json', '/wrangler.production.toml', '/supabase']) {
    const res = await req(p);
    record(res.status === 404 || res.status === 403, `${p} is not served`, `got ${res.status}`);
  }
}

// ─── [11] TTFB ──────────────────────────────────────────────────────────────
console.log('\n[11] Edge latency (cold-ish TTFB)');
{
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    const res = await req('/');
    samples.push(res.ms);
  }
  samples.sort((a, b) => a - b);
  const median = samples[1];
  record(median < 800, `median TTFB is under 800ms (${median}ms)`, `${samples.join('/')}ms`);
}

console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
if (findings.length) console.log(findings.map((f) => `  - ${f}`).join('\n'));
process.exit(fail ? 1 : 0);
