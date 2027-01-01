/**
 * Dynamic public product sitemap regression tests.
 *
 *   node scripts/test-sitemap.mjs
 */
import { readFileSync } from 'node:fs';
import sitemapHandler, { buildSitemapXml } from '../api/sitemap.mjs';
import { canonicalUrl, productRoutePath } from '../src/lib/product-url.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}\n       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`);
  }
}
function ok(value, label) { eq(Boolean(value), true, label); }

const origin = 'https://za-shm.vercel.app';

/** Stub the build-generated manifest so product shells always exist in tests. */
function withManifest(ids, fetchImpl) {
  return async (url, options) => {
    if (String(url).includes('/prerendered-products.json')) {
      return new Response(JSON.stringify({ ids }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return fetchImpl(url, options);
  };
}

console.log('\n[1] active and available product selection');
{
  const xml = buildSitemapXml([
    { id: 42, stock: 3 },
    { id: '42', stock: 4 },
    { id: 43, active: false, stock: 2 },
    { id: 44, stock: 0 },
    { id: 45, stock: 0, variantStock: { 'M-black': 2 }, sizes: ['M'], colors: ['black'] },
    { id: 46, stock: 5, variantStock: { 'M-black': 0 } },
    { id: 47, stock: 2, deleted: true },
    { id: 48, stock: 2, private: true },
    { id: 49, stock: null, variantStock: null },
    { id: 50, stock: '2' },
    { id: 51, stock: 2, variantStock: [] },
    { id: 52, stock: null, variantStock: {} },
    { id: 53, stock: 0, variantStock: { 'M-White': 3 }, sizes: ['M'], colors: ['Black'] },
    { id: 54, stock: 0, variantStock: { 'M-Black': 2 }, sizes: ['M'] },
  ], origin);
  eq((xml.match(/<loc>/g) || []).length, 6, 'includes static routes and four unique available products');
  ok(xml.includes(`${origin}/product/42`), 'includes the active in-stock product');
  ok(xml.includes(`${origin}/product/45`), 'uses declared-variant stock to recognize an available product');
  ok(xml.includes(`${origin}/product/50`) && xml.includes(`${origin}/product/51`),
    'accepts numeric stock strings and falls back when variant stock is absent or malformed');
  ok(!xml.includes('/product/43') && !xml.includes('/product/44') &&
     !xml.includes('/product/46') && !xml.includes('/product/47') &&
     !xml.includes('/product/48') && !xml.includes('/product/49') &&
     !xml.includes('/product/52') &&
     !xml.includes('/product/53') && !xml.includes('/product/54'),
  'excludes inactive, sold-out, deleted, private, null-stock, zero-variant, and orphaned-variant products');
}

console.log('\n[2] empty results and canonical routing');
{
  const emptyXml = buildSitemapXml([], origin);
  ok(emptyXml.includes(`<loc>${origin}/</loc>`) && emptyXml.includes(`<loc>${origin}/shop</loc>`),
    'empty product results preserve the home and shop URLs');
  eq((emptyXml.match(/<loc>/g) || []).length, 2, 'empty results contain no product URLs');

  const product = { id: 'sku & 1' };
  const path = productRoutePath(product);
  eq(path, '/product/sku%20%26%201', 'product path matches the existing router utility');
  const routes = read('src/lib/routes.js');
  ok(/import \{ productRoutePath \} from '\.\/product-url\.mjs'/.test(routes) &&
     /return productRoutePath\(selectedProduct\)/.test(routes),
  'existing pageUrl routing delegates to the shared product path utility');
  eq(canonicalUrl(path, origin), `${origin}/product/sku%20%26%201`,
    'canonical URL uses the site origin and encoded route');
  const xml = buildSitemapXml([{ ...product, stock: 1 }], origin);
  ok(xml.includes(`<loc>${origin}/product/sku%20%26%201</loc>`),
    'sitemap emits the canonical encoded product URL');

  const config = JSON.parse(read('vercel.json'));
  ok(config.rewrites.some((rewrite) =>
    rewrite.source === '/sitemap.xml' && rewrite.destination === '/api/sitemap'),
  'public sitemap path rewrites to the dynamic endpoint');
}

console.log('\n[3] public data source and pagination');
{
  const oldEnv = {};
  const envNames = [
    'SUPABASE_URL', 'VITE_SUPABASE_URL', 'REACT_APP_SUPABASE_URL',
    'SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY', 'REACT_APP_SUPABASE_ANON_KEY',
    'PUBLIC_BASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
  ];
  for (const name of envNames) oldEnv[name] = process.env[name];
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = `${origin}/`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'must-not-be-used';

  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = withManifest(['1', '1001'], async (url, options) => {
    requests.push({ url: String(url), options });
    const start = Number(String(options.headers.Range).split('-')[0]);
    const rows = start === 0
      ? Array.from({ length: 1000 }, (_, index) => ({ id: index + 1, stock: 1 }))
      : [{ id: 1001, stock: 1 }];
    return new Response(JSON.stringify(rows), { status: 200 });
  });
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      if (oldEnv[name] === undefined) delete process.env[name];
      else process.env[name] = oldEnv[name];
    }
  }

  eq(requests.length, 2, 'fetches all pages of public product rows');
  ok(requests.every(({ url }) => url.includes('/rest/v1/products_public?') &&
     url.includes('select=id%2Cstock%2CvariantStock%2Csizes%2Ccolors') && !url.includes('/products?')),
  'queries only the sanitized products_public view and every field availability needs');
  eq(requests[0].options.headers.apikey, 'public-anon-test-key', 'uses the public anon key');
  eq(requests[0].options.headers.Authorization, 'Bearer public-anon-test-key',
    'never uses the configured service-role key');
  ok(requests[1].options.headers.Range.startsWith('1000-'), 'requests the next page without skipping products');
  ok(response.body.includes(`${origin}/product/1001`), 'sitemap includes products from later pages');
  eq(response.headers['Content-Type'], 'application/xml; charset=utf-8', 'returns XML content type');
  eq(response.statusCode, 200, 'successful sitemap request returns HTTP 200');
  eq(response.headers['Cache-Control'], 'public, s-maxage=3600, stale-while-revalidate=86400',
    'successful sitemap response advertises the one-hour cache policy');
  eq(response.headers['Vercel-CDN-Cache-Control'], response.headers['Cache-Control'],
    'Vercel CDN receives the same explicit successful cache policy');
}

console.log('\n[3b] variant product through the real fetch path');
{
  // Production regression: products_public was queried without sizes/colors,
  // so isAvailable() saw an empty declared pool on every variant product and
  // the live sitemap listed no product at all. This section runs the handler
  // against a PostgREST stand-in that returns ONLY the requested columns — the
  // same way the real endpoint behaves — so a missing column in the select can
  // never pass unnoticed again.
  const oldEnv = {};
  const envNames = [
    'SUPABASE_URL', 'VITE_SUPABASE_URL', 'REACT_APP_SUPABASE_URL',
    'SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY', 'REACT_APP_SUPABASE_ANON_KEY',
    'PUBLIC_BASE_URL',
  ];
  for (const name of envNames) oldEnv[name] = process.env[name];
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  delete process.env.PUBLIC_BASE_URL;

  // Same shape the view returns for the live product: 18 sellable units across
  // declared combinations, 8 of them in keys whose colour is no longer declared.
  const row = {
    id: 1793739505270547,
    name: 'Jacket Boxy',
    stock: 18,
    sizes: ['S', 'M', 'L', 'XL'],
    colors: ['Black', 'Burgundy'],
    variantStock: {
      'S-Black': 7, 'M-Black': 5, 'L-Black': 5, 'M-Burgundy': 1,
      'M-White': 4, 'L-White': 4,
    },
  };
  const selects = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = withManifest([String(row.id)], async (url) => {
    const select = new URL(String(url)).searchParams.get('select') || '';
    selects.push(select);
    const columns = select.split(',').map((value) => value.trim()).filter(Boolean);
    const projected = {};
    for (const column of columns) {
      if (column in row) projected[column] = row[column];
    }
    return new Response(JSON.stringify([projected]), { status: 200 });
  });
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      if (oldEnv[name] === undefined) delete process.env[name];
      else process.env[name] = oldEnv[name];
    }
  }

  eq(selects.length, 1, 'a single page is fetched for the live product');
  const requested = (selects[0] || '').split(',').map((value) => value.trim());
  ok(requested.includes('sizes') && requested.includes('colors'),
    'the query requests the columns the availability rule reads');
  ok(response.body.includes(`<loc>${origin}/product/${row.id}</loc>`),
    'a product whose availability lives in its declared variants is listed');
  eq(response.headers['Cache-Control'], 'public, s-maxage=3600, stale-while-revalidate=86400',
    'a successful variant fetch keeps the one-hour cache policy');

  // The same row minus the declared lists is an invalid configuration, not a
  // product: it must stay out of the sitemap (mirrors atomic_place_order()).
  const orphanOnly = { id: 7, stock: 4, variantStock: { 'M-White': 4 } };
  const projectedOrphan = {};
  for (const column of Object.keys(orphanOnly)) projectedOrphan[column] = orphanOnly[column];
  const orphanXml = buildSitemapXml([projectedOrphan], origin);
  ok(!orphanXml.includes('/product/7'),
    'a variant pool with no declared sizes/colors is not advertised');
}

console.log('\n[4] safe handling of source failures');
{
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = origin;
  globalThis.fetch = withManifest([], async () => new Response('unavailable', { status: 503 }));
  let errors = 0;
  console.error = () => { errors += 1; };
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  eq(response.statusCode, 200, 'source failure still returns a valid fallback sitemap');
  ok(response.body.includes(`<loc>${origin}/</loc>`) && response.body.includes(`<loc>${origin}/shop</loc>`),
    'fallback retains static public routes');
  eq((response.body.match(/<loc>/g) || []).length, 2, 'fallback does not claim unknown product URLs');
  ok(response.headers['Cache-Control'].includes('s-maxage=300'), 'failure fallback uses a short cache duration');
  eq(response.headers['Vercel-CDN-Cache-Control'], response.headers['Cache-Control'],
    'Vercel CDN receives the short fallback cache policy');
  eq(errors, 1, 'source failure is reported to server logs');
}

console.log('\n[5] canonical origin validation');
{
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = 'https://preview--zashm.vercel.app/';
  globalThis.fetch = async () => { throw new Error('Sitemap must reject an unapproved origin before fetching'); };
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  ok(response.body.includes(`<loc>${origin}/</loc>`) && response.body.includes(`<loc>${origin}/shop</loc>`),
    'invalid or preview origin falls back to the known production canonical origin');
  ok(!response.body.includes('preview--zashm') && !response.body.includes('/product/'),
    'invalid origin is not emitted and product fetch is skipped');
}

console.log('\n[6] missing canonical origin');
{
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  delete process.env.PUBLIC_BASE_URL;
  globalThis.fetch = withManifest([], async () => new Response('[]', { status: 200 }));
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  ok(response.body.includes(`<loc>${origin}/</loc>`) && response.body.includes(`<loc>${origin}/shop</loc>`),
    'missing PUBLIC_BASE_URL uses the documented production canonical origin');
}

console.log('\n[7] method guard');
{
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  await sitemapHandler({ method: 'POST' }, response);
  eq(response.statusCode, 405, 'rejects non-GET requests');
  eq(response.headers.Allow, 'GET', 'advertises the supported method');
}

console.log('\n[8] product URLs are limited to ids with a static shell');
{
  const products = [{ id: 'old', stock: 2 }, { id: 'new', stock: 2 }];
  const filtered = buildSitemapXml(products, origin, new Set(['old']));
  ok(filtered.includes(`${origin}/product/old`), 'a prerendered product stays in the sitemap');
  ok(!filtered.includes(`${origin}/product/new`), 'a product created after the last deploy is withheld');

  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = origin;
  globalThis.fetch = withManifest(['old'], async () => new Response(JSON.stringify(products), { status: 200 }));
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  ok(response.body.includes(`${origin}/product/old`), 'the handler includes the prerendered product');
  ok(!response.body.includes(`${origin}/product/new`), 'the handler filters live rows through the manifest');
}

console.log('\n[9] an unavailable manifest fails closed');
{
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = origin;
  let productFetches = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/prerendered-products.json')) {
      return new Response('missing', { status: 404 });
    }
    productFetches += 1;
    return new Response(JSON.stringify([{ id: 'old', stock: 2 }]), { status: 200 });
  };
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  eq(productFetches, 0, 'a missing manifest skips the catalogue fetch entirely');
  eq((response.body.match(/<loc>/g) || []).length, 2, 'only home and shop remain in the fallback');
  ok(response.headers['Cache-Control'].includes('s-maxage=300'), 'the fallback uses the short cache window');
}

console.log('\n[10] staging origin through the server-side allow-list');
{
  const stagingOrigin = 'https://zashm-staging.workers.dev';
  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  };
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = stagingOrigin;
  process.env.ALLOWED_ORIGINS = `${stagingOrigin}, http://localhost:3000`;
  globalThis.fetch = withManifest(['p1'], async () =>
    new Response(JSON.stringify([{ id: 'p1', stock: 2 }]), { status: 200 })
  );
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  ok(response.body.includes(`<loc>${stagingOrigin}/product/p1</loc>`),
    'an approved Worker origin emits its own canonical product URLs');
  ok(!response.body.includes('za-shm.vercel.app'),
    'an approved Worker origin does not emit the retired Vercel origin');
  ok(response.headers['Cache-Control'].includes('s-maxage=3600'),
    'an approved staging origin keeps the successful cache policy');
}

console.log('\n[11] an unapproved origin stays non-canonical');
{
  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  };
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = 'https://attacker.example';
  process.env.ALLOWED_ORIGINS = 'https://za-shm.vercel.app';
  globalThis.fetch = async () => { throw new Error('Sitemap must reject an unapproved origin before fetching'); };
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  ok(response.body.includes(`<loc>${origin}/</loc>`) && !response.body.includes('attacker.example'),
    'an origin absent from ALLOWED_ORIGINS falls back to the known canonical origin');
  eq((response.body.match(/<loc>/g) || []).length, 2, 'the fallback still omits unverified products');
}

console.log('\n[12] a dedicated sitemap allow-list overrides CORS config');
{
  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    SITEMAP_ALLOWED_ORIGINS: process.env.SITEMAP_ALLOWED_ORIGINS,
  };
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = 'https://cors-only.example';
  process.env.ALLOWED_ORIGINS = 'https://staging.example, https://cors-only.example';
  process.env.SITEMAP_ALLOWED_ORIGINS = 'https://staging.example';
  globalThis.fetch = async () => { throw new Error('Sitemap must reject a CORS-only origin before fetching'); };
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  ok(response.body.includes(`<loc>${origin}/</loc>`) && !response.body.includes('cors-only.example'),
    'an origin present only in ALLOWED_ORIGINS is not treated as canonical');
  eq((response.body.match(/<loc>/g) || []).length, 2, 'the sitemap still emits the safe static fallback');
}

console.log('\n[13] SSO-safe bundled manifest on Vercel');
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'zashm-sitemap-'));
  mkdirSync(join(dir, 'build'));
  writeFileSync(join(dir, 'build', 'prerendered-products.json'), JSON.stringify({ ids: [' bundled-1 ', 'bundled-2'] }));

  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
    VERCEL: process.env.VERCEL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  };
  const oldCwd = process.cwd();
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.chdir(dir);
  process.env.VERCEL = '1';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  const previewOrigin = 'https://zashm-git-cloudflare-migration-zashm.vercel.app';
  process.env.PUBLIC_BASE_URL = previewOrigin;
  process.env.ALLOWED_ORIGINS = previewOrigin;
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(JSON.stringify([{ id: 'bundled-1', stock: 2 }, { id: 'bundled-2', stock: 2 }]), { status: 200 });
  };
  console.error = () => {};
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    process.chdir(oldCwd);
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    for (const [name, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  eq(fetches, 1, 'the bundled manifest replaces the blocked self-fetch');
  ok(response.body.includes('bundled-1') || response.body.includes('bundled-2'),
    'the bundled manifest supplies product ids for the sitemap');
  ok(!response.body.includes('za-shm.vercel.app'),
    'a Preview sitemap does not emit the Production canonical domain');
}

console.log('\n[14] a stale manifest id cannot keep a deleted product listed');
{
  const products = [{ id: 'live', stock: 2 }];
  const xml = buildSitemapXml(products, origin, new Set(['live', 'deleted']));
  ok(xml.includes(`${origin}/product/live`), 'the live product with a shell is listed');
  ok(!xml.includes(`${origin}/product/deleted`),
    'an id still present in a stale manifest is omitted once the live view drops it');

  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_ANON_KEY;
  const oldSite = process.env.PUBLIC_BASE_URL;
  const oldFetch = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
  process.env.PUBLIC_BASE_URL = origin;
  globalThis.fetch = withManifest(['live', 'deleted'], async () =>
    new Response(JSON.stringify([{ id: 'live', stock: 2 }]), { status: 200 })
  );
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await sitemapHandler({ method: 'GET' }, response);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [name, value] of [['SUPABASE_URL', oldUrl], ['SUPABASE_ANON_KEY', oldKey], ['PUBLIC_BASE_URL', oldSite]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  ok(response.body.includes(`${origin}/product/live`), 'the handler lists the live product');
  ok(!response.body.includes(`${origin}/product/deleted`),
    'the handler never lists a product missing from products_public');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
