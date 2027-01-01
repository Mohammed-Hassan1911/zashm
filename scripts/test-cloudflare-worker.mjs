import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  PRODUCTION_ENV_FLAG,
  PRODUCTION_SUPABASE_REF,
  STAGING_SUPABASE_REF,
  STAGING_WORKER_HOST,
  TEMP_WORKERS_DEV_FLAG,
  TEMP_WORKERS_DEV_ORIGIN,
  productionConfigProblems,
} from '../src/lib/production-env.mjs';
import {
  applySecurityHeaders,
  configuredSupabaseOrigin,
  contentSecurityPolicy,
  CSP,
  createVercelReqRes,
  finalizeVercelResponse,
  handleRequest,
  isPrivatePath,
  MAX_BUFFERED_BODY_BYTES,
  normalizePath,
  resetProductExistenceCache,
  SECURITY_HEADERS,
  VERCEL_TELEMETRY_SHIMS,
  VercelResponse,
} from '../src/lib/worker-runtime.mjs';

let passed = 0;
let failed = 0;

function report(condition, message, detail) {
  if (condition) {
    passed += 1;
    console.log(`ok - ${message}`);
  } else {
    failed += 1;
    console.log(`NOT OK - ${message}${detail ? ` :: ${detail}` : ''}`);
  }
}

function ok(value, message) {
  report(Boolean(value), message, `got ${String(value)}`);
}

function eq(actual, expected, message) {
  report(actual === expected, message, `got ${String(actual)}, expected ${String(expected)}`);
}

function section(n, title) {
  console.log(`\n[${n}] ${title}`);
}

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');
const require = createRequire(import.meta.url);
const { readBody, signSession } = require('../api/_lib.js');

section(1, 'wrangler configuration');
const wrangler = await read('wrangler.toml');
ok(wrangler.includes('name = "zashm-staging"'), 'worker keeps the zashm-staging project name');
ok(wrangler.includes('ZASHM_STOREFRONT_NOINDEX = "1"'), 'staging config pins the temporary noindex flag');
ok(wrangler.includes('main = "worker.mjs"'), 'entrypoint is worker.mjs');
ok(wrangler.includes('directory = "./build"'), 'static assets come from build/');
ok(wrangler.includes('binding = "ASSETS"'), 'ASSETS binding is declared');
eq(/not_found_handling = "([^"]+)"/.exec(wrangler)?.[1], '404-page', 'unknown routes stay real 404s');
eq(/html_handling = "([^"]+)"/.exec(wrangler)?.[1], 'none', 'no trailing-slash HTML redirects');
// Selective routing keeps the Worker in front of every dynamic/API route but
// lets Cloudflare Assets serve immutable files directly. Negative patterns
// have precedence, so the catch-all `/*` still covers private SPA routes,
// generated sitemaps and unknown 404s.
const workerFirst = /run_worker_first = \[([\s\S]*?)\]/.exec(wrangler)?.[1];
ok(!!workerFirst, 'run_worker_first uses selective route patterns');
const workerFirstPatterns = (workerFirst || '').match(/"[^"]+"/g)?.map((s) => s.slice(1, -1)) || [];
ok(workerFirstPatterns.includes('/*'), 'worker keeps the catch-all for dynamic routes');
for (const pattern of ['!/assets/*', '!/fonts/*', '!/*.css', '!/*.woff2', '!/*.webp', '!/*.jpg', '!/*.json']) {
  ok(workerFirstPatterns.includes(pattern), `static assets bypass the Worker (${pattern})`);
}
ok(!workerFirstPatterns.some((p) => /^!\/(api|sitemap|cart|checkout|wishlist|track|admin|product|_vercel)(\/|$)/.test(p)), 'no dynamic, private or telemetry route is excluded from the Worker');
// A broad `!/*.js` would swallow the Worker-generated Vercel telemetry shim.
ok(!workerFirstPatterns.includes('!/*.js'), 'the generated /_vercel telemetry shim still reaches the Worker');
const compatDate = /compatibility_date = "([^"]+)"/.exec(wrangler)?.[1] || '';
ok(compatDate >= '2025-04-01', `modern nodejs_compat date is pinned (${compatDate})`);

section(2, 'static header parity');
const headersFile = await read('public/_headers');
function headerBlock(text, marker) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === marker);
  const block = {};
  if (start < 0) return block;
  for (let i = start + 1; i < lines.length && lines[i].startsWith('  '); i += 1) {
    const line = lines[i].trim();
    const colon = line.indexOf(':');
    if (colon > -1) block[line.slice(0, colon)] = line.slice(colon + 1).trim();
  }
  return block;
}
const staticHeaders = headerBlock(headersFile, '/*');
const vercelConfig = JSON.parse(await read('vercel.json'));
const vercelWildcard = vercelConfig.headers.find((item) => item.source === '/(.*)' && !item.has);
const vercelHeaders = Object.fromEntries(
  (vercelWildcard ? vercelWildcard.headers : []).map(({ key, value }) => [key, value])
);
for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
  if (name === 'Content-Security-Policy') continue; // Vercel injects its Supabase origin at request time.
  eq(staticHeaders[name], expected, `_headers ${name} matches the Worker byte-for-byte`);
  eq(vercelHeaders[name], expected, `vercel.json ${name} matches the Worker byte-for-byte`);
}
// Vercel's static policy is intentionally Supabase-free; Routing Middleware
// adds only the Supabase origin configured for the active deployment.
const withoutSupabase = (value) => String(value).replace(/https:\/\/[^ ]+\.supabase\.co /g, '');
eq(vercelHeaders['Content-Security-Policy'], withoutSupabase(SECURITY_HEADERS['Content-Security-Policy']),
  'vercel.json CSP matches the Worker apart from the deployment-specific Supabase origin');
const cspLine = headersFile.split('\n').map((line) => line.trimStart()).find((line) => line.startsWith('Content-Security-Policy:'));
ok(Boolean(cspLine), 'CSP is present in _headers');
ok((headersFile || '').includes('__ZASHM_SUPABASE_ORIGIN__'), '_headers keeps the environment-neutral Supabase placeholder');
ok(!(headersFile || '').includes('supabase.co'), '_headers has no hard-coded Supabase project');
ok(!/script-src[^;]*'unsafe-inline'/.test(cspLine || ''), 'script-src has no unsafe-inline');
ok((cspLine || '').includes("frame-ancestors 'none'"), 'frame-ancestors stays none');
for (const route of ['/api/*', '/admin', '/admin/*', '/checkout', '/cart', '/wishlist', '/track']) {
  const block = new RegExp(`\\n${route.replace(/[/*]/g, '\\$&')}\\n([\\s\\S]*?)(?:\\n\\S|$)`);
  ok(block.test(headersFile), `_headers covers ${route}`);
}
ok(headersFile.includes('X-Robots-Tag: noindex, nofollow, noarchive'), 'private routes keep noindex');
ok(headersFile.includes('Cache-Control: public, max-age=31536000, immutable'), 'assets stay immutable-cached');

section('2b', 'deployment-specific Supabase isolation');
const STAGING_ORIGIN = 'https://sfenutmgfawuhmvwkmhv.supabase.co';
eq(configuredSupabaseOrigin({ REACT_APP_SUPABASE_URL: `${STAGING_ORIGIN}/` }), STAGING_ORIGIN,
  'a configured Supabase URL resolves to its exact origin');
eq(configuredSupabaseOrigin({ SUPABASE_URL: 'https://user:pass@evil.example/' }), '',
  'a URL with credentials is rejected instead of becoming a CSP source');
eq(configuredSupabaseOrigin({}), '', 'missing Supabase config resolves to no origin');
const stagingCsp = contentSecurityPolicy({ REACT_APP_SUPABASE_URL: STAGING_ORIGIN });
ok(stagingCsp.includes(`connect-src 'self' ${STAGING_ORIGIN} `), 'Staging Worker CSP allows the Staging Supabase origin');
ok(!stagingCsp.includes('ptegprcbtfylqhbnbkih'), 'Staging Worker CSP never allows the Production Supabase origin');
eq(contentSecurityPolicy({}), CSP, 'missing Worker config fails closed to the Supabase-free baseline');
ok(!CSP.includes('supabase.co'), 'the shared Worker CSP baseline contains no Supabase host');
// Build-time and request-time resolvers must privilege the same variable, or a
// static asset and a Worker response could allow different Supabase projects.
eq(configuredSupabaseOrigin({
  VITE_SUPABASE_URL: `${STAGING_ORIGIN}/`,
  REACT_APP_SUPABASE_URL: 'https://react-dummy.supabase.co/',
}), STAGING_ORIGIN, 'VITE_SUPABASE_URL wins when two project URLs are configured');
const viteSource = await read('vite.config.js');
ok(/buildEnv\.VITE_SUPABASE_URL\s*\|\|\s*buildEnv\.REACT_APP_SUPABASE_URL\s*\|\|\s*buildEnv\.SUPABASE_URL/.test(viteSource)
  && /process\.env\.VITE_SUPABASE_URL/.test(viteSource),
  'the build uses the same Supabase env precedence as the Worker (explicit process.env can override file env)');
ok(/const separateBuild = Boolean\(process\.env\.ZASHM_BUILD_DIR\)/.test(viteSource),
  'a separate build directory clears inherited REACT_APP_* values');
// Header helpers without an explicit env stay at the Supabase-free baseline
// even when the shell happens to export a Supabase URL (e.g. during a build).
const ambient = process.env.REACT_APP_SUPABASE_URL;
process.env.REACT_APP_SUPABASE_URL = STAGING_ORIGIN;
try {
  eq(applySecurityHeaders(new Response('ok'), '/admin', new URL('https://zashm.example/admin')).headers.get('Content-Security-Policy'),
    CSP, 'header helpers ignore ambient process.env when no env is passed');
} finally {
  if (ambient === undefined) delete process.env.REACT_APP_SUPABASE_URL;
  else process.env.REACT_APP_SUPABASE_URL = ambient;
}

section(3, 'api route coverage');
const workerSource = await read('src/lib/worker-runtime.mjs');
const workerEntry = await read('worker.mjs');
ok(!workerSource.includes('ptegprcbtfylqhbnbkih'), 'worker runtime has no hard-coded Production Supabase ref');
ok(!/^export\s+(const|let|var|function|async function|class)\s/m.test(workerEntry),
  'runtime entry has no named exports that workerd would reject');
ok(workerEntry.includes("import { handleRequest } from './src/lib/worker-runtime.mjs'"),
  'runtime entry delegates to the shared handler module');
ok(!wrangler.includes('supabase.co'), 'wrangler.toml pins no Supabase host');
for (const file of [
  'api/orders.js',
  'api/auth.js',
  'api/sitemap.mjs',
  'api/coupons/validate.js',
  'api/_bundles.js',
  'api/_game.js',
  'api/reviews.js',
  'api/admin/products.js',
  'api/admin/orders.js',
  'api/admin/coupons.js',
  'api/admin/_bundles.js',
  'api/admin/_game-coupons.js',
  'api/admin/users.js',
  'api/admin/reviews.js',
  'api/admin/upload.js',
]) {
  ok(workerSource.includes(file), `worker routes ${file}`);
}
ok(workerSource.includes("__zshm_route: 'errors'"), '/api/errors rewrite is preserved');
ok(workerSource.includes("__zshm_route: 'game'"), '/api/game rewrite is preserved');
ok((await read('api/_game.js')).includes("require('./_game-pool')"), 'game handler imports the shared pool contract');
ok(workerSource.includes("['/api/admin/game-coupons', { handler: adminGameCouponsHandler }]"),
  '/api/admin/game-coupons is registered in the Worker');
const gameOptions = await handleRequest(new Request('https://zashm.example/api/game', { method: 'OPTIONS' }), {});
eq(gameOptions.status, 204, '/api/game dispatches through the Worker adapter');
eq(gameOptions.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', '/api/game response gets noindex');

section(4, 'Vercel req/res adapter');
const request = new Request('https://zashm.example/api/orders?track=ZSH-1&tk=abc', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'cf-connecting-ip': '197.210.54.7',
    cookie: 'zashm_csrf=csrf-1; zashm_session=sess-1',
    'x-csrf-token': 'csrf-1',
  },
  body: JSON.stringify({ hello: 'world' }),
});
const { req, res } = await createVercelReqRes(request);
eq(req.method, 'POST', 'method is forwarded');
eq(req.query.track, 'ZSH-1', 'query string is forwarded');
eq(req.headers['x-real-ip'], '197.210.54.7', 'trusted Cloudflare IP replaces forwarded chain');
eq(req.socket.remoteAddress, '197.210.54.7', 'socket IP is available to clientIp()');
eq(req.headers.cookie.includes('zashm_csrf'), true, 'cookie header is preserved');
eq(req.headers['x-csrf-token'], 'csrf-1', 'the double-submit CSRF header is preserved');
res.setHeader('Content-Type', 'application/json; charset=utf-8');
eq(res.getHeader('content-type'), 'application/json; charset=utf-8', 'setHeader/getHeader are case-insensitive');
res.setHeader('Set-Cookie', ['a=1; HttpOnly', 'b=2; Secure']);
res.statusCode = 201;
res.end('{"ok":true}');
const finalized = finalizeVercelResponse(res);
eq(finalized.status, 201, 'status code is forwarded');
eq(await finalized.text(), '{"ok":true}', 'body is forwarded');
ok(finalized.headers.getSetCookie().length === 2, 'multiple Set-Cookie values survive');
const emptyRes = new VercelResponse();
emptyRes.statusCode = 204;
emptyRes.end();
eq(finalizeVercelResponse(emptyRes).body, null, '204 has no response body');

const chunks = [];
let ended = false;
await new Promise((resolve) => {
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => { ended = true; resolve(); });
  req.on('error', resolve);
});
eq(JSON.parse(Buffer.concat(chunks).toString('utf8')).hello, 'world', 'readBody-style stream emits JSON bytes');
ok(ended, 'readBody-style stream emits end');

section(5, 'security headers');
eq(normalizePath('/shop/'), '/shop', 'trailing slash is normalized');
eq(normalizePath('/'), '/', 'root stays root');
ok(isPrivatePath('/admin'), '/admin is private');
ok(isPrivatePath('/api'), '/api is private');
ok(isPrivatePath('/api/admin/orders'), '/api subpaths are private');
ok(isPrivatePath('/cart/extra'), '/cart subpaths are private');
ok(isPrivatePath('/', new URL('https://zashm.example/?track=ZSH-1')), 'tracking links are private');
ok(!isPrivatePath('/shop'), 'public shop is not private');
const secured = applySecurityHeaders(new Response('ok'), '/admin', new URL('https://zashm.example/admin'));
eq(secured.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', 'noindex header is applied by the worker');
for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
  eq(secured.headers.get(name), expected, `worker response ${name} matches the shared source`);
}
const apiNoindex = applySecurityHeaders(new Response('ok'), '/api/orders', new URL('https://zashm.example/api/orders'));
eq(apiNoindex.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', 'API responses keep noindex on the Worker path');
const tempNoindex = applySecurityHeaders(
  new Response('ok'),
  '/shop',
  new URL('https://zashm.example/shop'),
  { ZASHM_STOREFRONT_NOINDEX: '1' }
);
eq(tempNoindex.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', 'temporary storefront flag adds noindex to public pages');
eq(tempNoindex.status, 200, 'noindex does not block visitor access');
const indexableShop = applySecurityHeaders(new Response('ok'), '/shop', new URL('https://zashm.example/shop'));
eq(indexableShop.headers.get('X-Robots-Tag'), null, 'public pages stay indexable without the temporary flag');

section(6, 'request routing');
const assets = {
  async fetch() {
    return new Response('<html>zashm</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
};
const spaResponse = await handleRequest(new Request('https://zashm.example/admin'), { ASSETS: assets });
eq(spaResponse.status, 200, 'SPA route returns 200');
eq(spaResponse.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate', 'index.html is revalidated');
eq(spaResponse.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', '/admin gets noindex on the Worker path');
const noindexEnv = { ASSETS: assets, ZASHM_STOREFRONT_NOINDEX: '1' };
const shopShellResponse = await handleRequest(new Request('https://zashm.example/shop'), noindexEnv);
eq(shopShellResponse.status, 200, 'temporary noindex does not block /shop');
eq(shopShellResponse.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', '/shop shell gets noindex through handleRequest');
const rootShellResponse = await handleRequest(new Request('https://zashm.example/'), noindexEnv);
eq(rootShellResponse.status, 200, 'temporary noindex does not block /');
eq(rootShellResponse.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', 'root shell gets noindex through handleRequest');
const productResponse = await handleRequest(new Request('https://zashm.example/product/123'), { ASSETS: assets });
eq(productResponse.status, 200, 'product deep link returns the SPA');
const apiGuard = await handleRequest(new Request('https://zashm.example/api/sitemap', { method: 'POST' }), {});
eq(apiGuard.status, 405, 'API method guard still runs through the adapter');
eq(apiGuard.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive', 'generated API response gets noindex');
const missing = {
  async fetch() {
    return new Response('<html>404</html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
};
const notFound = await handleRequest(new Request('https://zashm.example/does-not-exist'), { ASSETS: missing });
eq(notFound.status, 404, 'unknown routes remain 404');
ok((notFound.headers.get('Content-Security-Policy') || '').length > 20, '404 responses keep the CSP');

section(7, 'sitemap on a staging Worker origin');
const sitemapEnvNames = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'PUBLIC_BASE_URL', 'ALLOWED_ORIGINS'];
const oldSitemapEnv = Object.fromEntries(sitemapEnvNames.map((name) => [name, process.env[name]]));
const originalFetch = globalThis.fetch;
const fetchTargets = [];
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';
process.env.PUBLIC_BASE_URL = 'https://zashm-staging.workers.dev';
process.env.ALLOWED_ORIGINS = 'https://zashm-staging.workers.dev, http://localhost:3000';
globalThis.fetch = async (url) => {
  const target = String(url);
  fetchTargets.push(target);
  if (target.includes('/rest/v1/products_public')) {
    return new Response(JSON.stringify([{ id: 'p1', stock: 2 }]), { status: 200 });
  }
  return new Response('unexpected self-fetch', { status: 500 });
};
const manifestAssets = {
  async fetch(request) {
    if (new URL(request.url).pathname === '/prerendered-products.json') {
      return new Response(JSON.stringify({ ids: ['p1'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('missing', { status: 404 });
  },
};
let sitemapResponse;
try {
  sitemapResponse = await handleRequest(
    new Request('https://zashm-staging.workers.dev/sitemap.xml'),
    { ASSETS: manifestAssets }
  );
} finally {
  globalThis.fetch = originalFetch;
  for (const name of sitemapEnvNames) {
    if (oldSitemapEnv[name] === undefined) delete process.env[name];
    else process.env[name] = oldSitemapEnv[name];
  }
}
const sitemapBody = await sitemapResponse.text();
eq(sitemapResponse.status, 200, 'Worker sitemap returns 200');
ok(sitemapBody.includes('<loc>https://zashm-staging.workers.dev/product/p1</loc>'),
  'an approved staging origin yields real product URLs');
ok(!sitemapBody.includes('za-shm.vercel.app'), 'sitemap stops pointing at the retired Vercel origin');
ok(fetchTargets.length === 1 && fetchTargets[0].includes('/rest/v1/products_public'),
  'manifest is read from local assets, not a self-fetch');

const bindingNames = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'PUBLIC_BASE_URL', 'ALLOWED_ORIGINS'];
const oldBindings = Object.fromEntries(bindingNames.map((name) => [name, process.env[name]]));
for (const name of bindingNames) delete process.env[name];
globalThis.fetch = async (url) => {
  if (String(url).includes('/rest/v1/products_public')) {
    return new Response(JSON.stringify([{ id: 'p1', stock: 2 }]), { status: 200 });
  }
  return new Response('unexpected self-fetch', { status: 500 });
};
let bindingResponse;
try {
  bindingResponse = await handleRequest(
    new Request('https://zashm-staging.workers.dev/sitemap.xml'),
    {
      ASSETS: manifestAssets,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-test-key',
      PUBLIC_BASE_URL: 'https://zashm-staging.workers.dev',
      ALLOWED_ORIGINS: 'https://zashm-staging.workers.dev',
    }
  );
} finally {
  globalThis.fetch = originalFetch;
  for (const name of bindingNames) {
    if (oldBindings[name] === undefined) delete process.env[name];
    else process.env[name] = oldBindings[name];
  }
}
ok((await bindingResponse.text()).includes('<loc>https://zashm-staging.workers.dev/product/p1</loc>'),
  'Worker bindings reach handlers that read process.env');

section(8, 'bounded body handling');
const shimReq = (await createVercelReqRes(
  new Request('https://zashm.example/api/orders', { method: 'POST', body: '{}' })
)).req;
ok(['resume', 'pause', 'destroy'].every((name) => typeof shimReq[name] === 'function'),
  'stream control methods required by readBody() exist');
let arrayBufferCalls = 0;
const oversizedRequest = {
  url: 'https://zashm.example/api/orders',
  method: 'POST',
  headers: new Map([['content-length', String(MAX_BUFFERED_BODY_BYTES + 1)]]),
  async arrayBuffer() {
    arrayBufferCalls += 1;
    return new ArrayBuffer(2);
  },
};
const { req: bigReq } = await createVercelReqRes(oversizedRequest);
let seenLength = 0;
let forwarded = null;
bigReq.on('data', (chunk) => { seenLength = chunk.length; bigReq.resume(); });
bigReq.on('end', () => {});
bigReq.on('error', (error) => { forwarded = error; });
bigReq.resume = () => { throw new Error('resume failed'); };
await new Promise((resolve) => queueMicrotask(resolve));
eq(arrayBufferCalls, 0, 'a declared oversized body is never buffered');
ok(seenLength > MAX_BUFFERED_BODY_BYTES, 'readBody-style guard sees the oversized length');
eq(forwarded && forwarded.message, 'resume failed', 'a throwing stream callback is forwarded, not left uncaught');

const brokenRequest = {
  url: 'https://zashm.example/api/orders',
  method: 'POST',
  headers: new Map(),
  async arrayBuffer() { throw new Error('stream failed'); },
};
const { req: brokenReq } = await createVercelReqRes(brokenRequest);
let bodyFailure = null;
await new Promise((resolve) => {
  brokenReq.on('data', () => {});
  brokenReq.on('end', resolve);
  brokenReq.on('error', (error) => { bodyFailure = error; resolve(); });
});
eq(bodyFailure && bodyFailure.message, 'stream failed', 'body stream errors reach readBody() instead of escaping');

section(9, 'Vercel-only telemetry on Cloudflare');
const shimPath = '/_vercel/speed-insights/script.js';
ok(VERCEL_TELEMETRY_SHIMS.has(shimPath), 'the Vercel Speed Insights path is shimmed');
const noAssets = {
  ASSETS: {
    fetch() { throw new Error('telemetry shim must not touch ASSETS'); },
  },
};
const shimResponse = await handleRequest(
  new Request(`https://zashm-staging.workers.dev${shimPath}`),
  noAssets
);
eq(shimResponse.status, 200, 'shim avoids the 404 console error');
eq(shimResponse.headers.get('content-type'), 'application/javascript; charset=utf-8', 'shim is executable JS');
eq(shimResponse.headers.get('cache-control'), 'no-store', 'shim is never cached');
eq(shimResponse.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive', 'shim is noindexed');
eq(shimResponse.headers.get('content-security-policy'), CSP, 'shim keeps the full CSP');
ok(!/window\.si|vitals|sendBeacon/.test(await shimResponse.text()), 'shim sends no vitals');
const notFoundAssets = {
  fetch: async () => new Response('not found', { status: 404 }),
};
const unknownTelemetry = await handleRequest(
  new Request('https://zashm-staging.workers.dev/_vercel/analytics/script.js'),
  { ASSETS: notFoundAssets }
);
eq(unknownTelemetry.status, 404, 'unrecognised Vercel paths still reach the static 404 handler');

section(10, 'product 404 parity for shoppers and crawlers');
function snapshotEnv(names) {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}
function restoreEnv(old) {
  for (const [name, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
const envNames = [
  'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'REACT_APP_SUPABASE_URL',
  'REACT_APP_SUPABASE_ANON_KEY', 'PUBLIC_BASE_URL', 'ALLOWED_ORIGINS',
];
const crawlerEnvBackup = snapshotEnv(envNames);
const fetchBeforeCrawler = globalThis.fetch;
let lookups = 0;
let lookupRows = [];
const crawlerAssets = {
  async fetch(input) {
    const target = String(input && input.url ? input.url : input);
    if (target.includes('/404.html')) {
      return new Response('<html>shipped 404</html>', { status: 200 });
    }
    return new Response('<html>spa shell</html>', { status: 200 });
  },
};
const crawlerBindings = {
  ASSETS: crawlerAssets,
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'public-anon-test-key',
};
try {
  globalThis.fetch = async () => {
    lookups += 1;
    return new Response(JSON.stringify(lookupRows), { status: 200 });
  };

  resetProductExistenceCache();
  lookups = 0;
  const missing = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/999999999', {
      headers: { 'user-agent': 'Mozilla/5.0' },
    }),
    crawlerBindings
  );
  eq(missing.status, 404, 'a shopper gets a real 404 for an unknown product id');
  eq(await missing.text(), '<html>shipped 404</html>', 'the shipped 404.html is reused');
  ok((missing.headers.get('x-robots-tag') || '').includes('noindex'),
    'the product 404 is noindexed');
  eq(lookups, 1, 'one public-view existence lookup is made');

  const cachedMissing = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/999999999', {
      headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
    }),
    crawlerBindings
  );
  eq(cachedMissing.status, 404, 'crawlers get the same 404');
  eq(lookups, 1, 'the negative answer is cached per isolate');

  resetProductExistenceCache();
  lookups = 0;
  lookupRows = [{ id: '999999999' }];
  const existing = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/999999999', {
      headers: { 'user-agent': 'Bingbot' },
    }),
    crawlerBindings
  );
  eq(existing.status, 200, 'an existing product keeps its 200');
  eq(lookups, 1, 'an existing product is looked up once');
  await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/999999999'),
    crawlerBindings
  );
  eq(lookups, 1, 'the positive answer is cached too');

  resetProductExistenceCache();
  lookups = 0;
  lookupRows = [];
  let manifestReads = 0;
  let shellReads = 0;
  const manifestBindings = {
    ...crawlerBindings,
    ASSETS: {
      async fetch(input) {
        const target = String(input && input.url ? input.url : input);
        if (target.includes('/prerendered-products.json')) {
          manifestReads += 1;
          return new Response(JSON.stringify({ ids: ['424242'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (target.includes('/product/424242/index.html')) {
          shellReads += 1;
          return new Response('<html><head><title>Deleted — ZASHM</title></head></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('<html>spa shell</html>', { status: 200 });
      },
    },
  };
  const fromManifest = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/424242'),
    manifestBindings
  );
  eq(fromManifest.status, 404, 'a product id listed in the build manifest but absent live is 404');
  ok(!(await fromManifest.text()).includes('Deleted — ZASHM'),
    'the stale prerendered shell is never served for a deleted product');
  eq(lookups, 1, 'a manifest-listed id still requires one live lookup');
  eq(manifestReads, 0, 'the product route never reads the build manifest');
  eq(shellReads, 0, 'a deleted product shell is not even opened');

  resetProductExistenceCache();
  lookups = 0;
  lookupRows = [{ id: '424242' }];
  const liveWithShell = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/424242'),
    manifestBindings
  );
  eq(liveWithShell.status, 200, 'a live product with a static shell answers 200');
  ok((await liveWithShell.text()).includes('Deleted — ZASHM'),
    'the shell is served after the live existence check succeeds');
  eq(lookups, 1, 'the live lookup confirms existence before serving the shell');
  eq(shellReads, 1, 'the live product shell is read once');
  eq(manifestReads, 0, 'existence never comes from the manifest');

  resetProductExistenceCache();
  lookups = 0;
  lookupRows = [];
  const malformed = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/not-a-number'),
    crawlerBindings
  );
  eq(malformed.status, 404, 'a malformed product id is a real 404');
  eq(lookups, 0, 'a malformed id never reaches the database');

  resetProductExistenceCache();
  lookupRows = [];
  globalThis.fetch = async () => { throw new Error('supabase down'); };
  const failOpen = await handleRequest(
    new Request('https://zashm-staging.workers.dev/product/123456789'),
    crawlerBindings
  );
  eq(failOpen.status, 200, 'a database outage fails open instead of 404ing a real product');
} finally {
  globalThis.fetch = fetchBeforeCrawler;
  resetProductExistenceCache();
  restoreEnv(crawlerEnvBackup);
}

section(11, 'bounded streaming body');
let megabytesRead = 0;
const hugeBody = new ReadableStream({
  pull(controller) {
    if (megabytesRead >= 9) {
      controller.close();
      return;
    }
    megabytesRead += 1;
    controller.enqueue(new Uint8Array(1024 * 1024));
  },
});
let streamReaderCalls = 0;
const nativeHugeReader = hugeBody.getReader.bind(hugeBody);
hugeBody.getReader = () => {
  streamReaderCalls += 1;
  return nativeHugeReader();
};
const streamingRequest = {
  url: 'https://zashm.example/api/orders',
  method: 'POST',
  headers: new Map([['content-length', '2']]),
  body: hugeBody,
  async arrayBuffer() { throw new Error('arrayBuffer must not be used for a stream'); },
};
const { req: streamReq } = await createVercelReqRes(streamingRequest);
eq(streamReaderCalls, 0, 'no body is read before readBody() asks for data');
let streamError = null;
await new Promise((resolve) => {
  streamReq.on('data', () => {});
  streamReq.on('end', resolve);
  streamReq.on('error', (error) => { streamError = error; resolve(); });
});
eq(streamError && streamError.status, 413, 'an understated Content-Length still yields 413');
ok(megabytesRead <= 9 && megabytesRead > 8,
  `the reader stops at the cap plus one chunk (${megabytesRead} MiB)`);

let guardedReaderCalls = 0;
const guardedStream = new ReadableStream({ start(controller) { controller.close(); } });
const nativeGetReader = guardedStream.getReader.bind(guardedStream);
guardedStream.getReader = () => {
  guardedReaderCalls += 1;
  return nativeGetReader();
};
const guardedResponse = await handleRequest(
  new Request('https://zashm-staging.workers.dev/api/sitemap', {
    method: 'POST',
    body: guardedStream,
    duplex: 'half',
  }),
  {}
);
eq(guardedResponse.status, 405, 'a method-guarded POST is rejected by the handler');
eq(guardedReaderCalls, 0, 'a rejected route never touches the body stream');

let routeChunksRead = 0;
let routeCancels = 0;
const routeStream = new ReadableStream({
  pull(controller) {
    if (routeChunksRead >= 7) {
      controller.close();
      return;
    }
    routeChunksRead += 1;
    controller.enqueue(new Uint8Array(1024 * 1024));
  },
});
const nativeRouteReader = routeStream.getReader.bind(routeStream);
routeStream.getReader = () => {
  const reader = nativeRouteReader();
  const nativeCancel = reader.cancel.bind(reader);
  reader.cancel = async (...args) => {
    routeCancels += 1;
    return nativeCancel(...args);
  };
  return reader;
};
const { req: routeReq } = await createVercelReqRes({
  url: 'https://zashm.example/api/coupons/validate',
  method: 'POST',
  headers: new Map([
    ['content-type', 'application/json'],
    ['content-length', '2'],
  ]),
  body: routeStream,
  async arrayBuffer() { throw new Error('arrayBuffer must not be used for a stream'); },
});
let routeError = null;
try {
  await readBody(routeReq, 4 * 1024);
} catch (error) {
  routeError = error;
}
eq(routeError && routeError.status, 413, 'a small route cap rejects a lying stream with 413');
ok(routeChunksRead <= 2,
  `the stream stops within one buffered chunk of the route cap (${routeChunksRead} read)`);
eq(routeCancels, 1, 'the underlying reader is cancelled when the route rejects');

section(12, 'origin and CSRF gates through the Worker');
const gateBackup = snapshotEnv(['ALLOWED_ORIGINS', 'SESSION_SECRET']);
const gateEnv = { ALLOWED_ORIGINS: 'https://zashm-staging.workers.dev' };
process.env.SESSION_SECRET = 'worker-test-session-secret';
const signedSession = signSession({ id: 'u1', role: 'admin', name: 'Test', email: 'test@example.invalid' });
const sessionCookie = `zashm_session=${encodeURIComponent(signedSession)}; zashm_csrf=csrf-ok`;
try {
  const preflight = await handleRequest(
    new Request('https://zashm-staging.workers.dev/api/orders', {
      method: 'OPTIONS',
      headers: { origin: 'https://zashm-staging.workers.dev' },
    }),
    gateEnv
  );
  eq(preflight.status, 204, 'an allowed preflight returns 204');
  eq(preflight.headers.get('access-control-allow-origin'), 'https://zashm-staging.workers.dev',
    'the allow-listed Origin is reflected');
  eq(preflight.headers.get('access-control-allow-credentials'), 'true', 'credentials stay allowed');
  ok((preflight.headers.get('vary') || '').includes('Origin'), 'the preflight varies on Origin');
  ok((preflight.headers.get('x-robots-tag') || '').includes('noindex'), 'API preflights stay noindexed');

  const foreign = await handleRequest(
    new Request('https://zashm-staging.workers.dev/api/orders', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    }),
    gateEnv
  );
  eq(foreign.status, 403, 'a foreign Origin is rejected before any handler work');

  const anonymous = await handleRequest(
    new Request('https://zashm-staging.workers.dev/api/admin/products', {
      method: 'POST',
      headers: {
        origin: 'https://zashm-staging.workers.dev',
        'content-type': 'application/json',
      },
      body: '{}',
    }),
    gateEnv
  );
  eq(anonymous.status, 401, 'admin mutations without a session return 401');

  const adminPost = (csrf) => new Request('https://zashm-staging.workers.dev/api/admin/products', {
    method: 'POST',
    headers: {
      origin: 'https://zashm-staging.workers.dev',
      'content-type': 'application/json',
      cookie: sessionCookie,
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    },
    body: '{}',
  });
  const badCsrf = await handleRequest(adminPost('wrong'), gateEnv);
  eq(badCsrf.status, 403, 'a signed session with the wrong CSRF token is rejected');
  ok((await badCsrf.text()).includes('CSRF validation failed'),
    'the failure is specifically the CSRF check');

  const oldSessionLog = console.error;
  console.error = () => {};
  let goodCsrf;
  try {
    goodCsrf = await handleRequest(adminPost('csrf-ok'), gateEnv);
  } finally {
    console.error = oldSessionLog;
  }
  const goodBody = await goodCsrf.text();
  ok(goodCsrf.status !== 403 || !goodBody.includes('CSRF validation failed'),
    'a matching CSRF token passes the double-submit check');
} finally {
  restoreEnv(gateBackup);
}

section(13, 'Set-Cookie survives the final response rewrite');
const cookieResponse = new Response('ok', { status: 200 });
cookieResponse.headers.append(
  'Set-Cookie',
  'zashm_session=abc; HttpOnly; Secure; SameSite=Strict; Path=/'
);
cookieResponse.headers.append('Set-Cookie', 'zashm_csrf=def; Path=/');
const rewrittenCookies = applySecurityHeaders(
  cookieResponse,
  '/api/auth',
  new URL('https://zashm-staging.workers.dev/api/auth')
);
const cookies = typeof rewrittenCookies.headers.getSetCookie === 'function'
  ? rewrittenCookies.headers.getSetCookie()
  : [rewrittenCookies.headers.get('set-cookie')];
eq(cookies.length, 2, 'both cookies survive applySecurityHeaders');
ok(cookies.some((value) => /zashm_session=/.test(value) && /HttpOnly/i.test(value)),
  'the session cookie stays HttpOnly');
ok(cookies.some((value) => /zashm_csrf=/.test(value) && !/HttpOnly/i.test(value)),
  'the CSRF cookie stays readable by JavaScript');

section(14, 'asset binding failures keep the security contract');
const brokenAssets = {
  fetch() { throw new Error('binding unavailable'); },
};
const oldConsoleError = console.error;
console.error = () => {};
try {
  for (const [route, privateRoute] of [['/admin', true], ['/shop', false]]) {
    const failed = await handleRequest(
      new Request(`https://zashm-staging.workers.dev${route}`),
      { ASSETS: brokenAssets }
    );
    eq(failed.status, 500, `a broken ASSETS binding yields 500 for ${route}`);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      eq(failed.headers.get(name), value, `${route} 500 keeps ${name}`);
    }
    eq((failed.headers.get('x-robots-tag') || '').includes('noindex'), privateRoute,
      `${route} 500 keeps the correct indexing policy`);
  }
} finally {
  console.error = oldConsoleError;
}

section(15, 'prerendered product shells and API sitemap parity');
const prerenderLookups = [];
const prerenderAssets = {
  async fetch(request) {
    const assetPath = new URL(request.url).pathname;
    prerenderLookups.push(assetPath);
    if (assetPath === '/product/123/index.html') {
      return new Response(
        '<html><head><title>Jacket — ZASHM</title>' +
          '<script type="application/ld+json" id="zashm-product-jsonld">{}</script></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    if (assetPath === '/404.html') {
      return new Response('<html><title>Page Not Found — ZASHM</title><h1>404</h1></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (assetPath === '/prerendered-products.json') {
      return new Response(JSON.stringify({ ids: ['123'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('<html>zashm shell</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
};
const originalPrerenderFetch = globalThis.fetch;
const prerenderFetchTargets = [];
const prerenderEnv = {
  ASSETS: prerenderAssets,
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'public-anon-test-key',
};
let prerenderedProduct;
let malformedProduct;
let deletedProduct;
try {
  globalThis.fetch = async (url) => {
    const target = String(url);
    prerenderFetchTargets.push(target);
    if (target.includes('/rest/v1/products_public')) {
      return new Response(JSON.stringify([{ id: '123' }]), { status: 200 });
    }
    return new Response('unexpected fetch', { status: 500 });
  };
  resetProductExistenceCache();
  prerenderedProduct = await handleRequest(
    new Request('https://zashm.example/product/123'),
    prerenderEnv
  );

  resetProductExistenceCache();
  globalThis.fetch = async (url) => {
    const target = String(url);
    prerenderFetchTargets.push(target);
    if (target.includes('/rest/v1/products_public')) return new Response('[]', { status: 200 });
    return new Response('unexpected fetch', { status: 500 });
  };
  deletedProduct = await handleRequest(
    new Request('https://zashm.example/product/123'),
    prerenderEnv
  );

  resetProductExistenceCache();
  malformedProduct = await handleRequest(
    new Request('https://zashm.example/product/not-a-number'),
    prerenderEnv
  );
} finally {
  globalThis.fetch = originalPrerenderFetch;
  resetProductExistenceCache();
}
const prerenderedBody = await prerenderedProduct.text();
eq(prerenderedProduct.status, 200, 'a live prerendered product returns 200');
ok(prerenderedBody.includes('Jacket — ZASHM'), 'product deep link serves product-specific metadata');
ok(prerenderedBody.includes('id="zashm-product-jsonld"'), 'the shipped Product JSON-LD survives');
eq(prerenderedProduct.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate',
  'prerendered product HTML is revalidated');
ok((prerenderedProduct.headers.get('Content-Security-Policy') || '').length > 20,
  'prerendered product HTML keeps the CSP');
ok(prerenderLookups.includes('/product/123/index.html'), 'the build product shell was read from ASSETS');
ok(prerenderFetchTargets.some((target) => target.includes('/rest/v1/products_public') && target.includes('eq.123')),
  'the product route verifies the id against the live public view before serving its shell');
eq(deletedProduct.status, 404, 'a deleted product answers 404 even when an old shell file exists');
ok(!(await deletedProduct.text()).includes('Jacket — ZASHM'),
  'the stale product shell is withheld after the product disappears');
eq(malformedProduct.status, 404, 'a non-numeric product id answers 404');
ok(!prerenderLookups.includes('/product/not-a-number/index.html'),
  'a non-numeric product id cannot address a prerendered asset path');

const apiSitemapEnvNames = [
  'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'PUBLIC_BASE_URL',
  'ALLOWED_ORIGINS', 'SITEMAP_ALLOWED_ORIGINS',
];
const oldApiSitemapEnv = Object.fromEntries(apiSitemapEnvNames.map((name) => [name, process.env[name]]));
for (const name of apiSitemapEnvNames) delete process.env[name];
const sitemapFetchTargets = [];
const originalApiSitemapFetch = globalThis.fetch;
const originalApiSitemapError = console.error;
const sitemapErrors = [];
globalThis.fetch = async (url) => {
  const target = String(url);
  sitemapFetchTargets.push(target);
  if (target.includes('/rest/v1/products_public')) {
    return new Response(JSON.stringify([{ id: '123', stock: 1 }]), { status: 200 });
  }
  return new Response('unexpected self-fetch', { status: 500 });
};
console.error = (...args) => sitemapErrors.push(args.join(' '));
let apiSitemapResponse;
try {
  apiSitemapResponse = await handleRequest(
    new Request('https://zashm.example/api/sitemap'),
    {
      ASSETS: prerenderAssets,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-test-key',
      PUBLIC_BASE_URL: 'https://zashm.example',
      ALLOWED_ORIGINS: 'https://zashm.example',
    }
  );
} finally {
  globalThis.fetch = originalApiSitemapFetch;
  console.error = originalApiSitemapError;
  for (const name of apiSitemapEnvNames) {
    if (oldApiSitemapEnv[name] === undefined) delete process.env[name];
    else process.env[name] = oldApiSitemapEnv[name];
  }
}
const apiSitemapBody = await apiSitemapResponse.text();
eq(apiSitemapResponse.status, 200, '/api/sitemap on the Worker returns 200');
ok(apiSitemapBody.includes('<loc>https://zashm.example/product/123</loc>'),
  '/api/sitemap gets the same local prerender manifest as /sitemap.xml');
ok(!apiSitemapBody.includes('za-shm.vercel.app'),
  '/api/sitemap never falls back to the retired Vercel canonical origin');
ok(sitemapFetchTargets.every((target) => !target.includes('prerendered-products.json')),
  '/api/sitemap reads the manifest from ASSETS without a self-fetch');
ok(sitemapErrors.every((line) => !line.includes('Could not generate product URLs')),
  '/api/sitemap does not log a source failure on a healthy staging origin');

section(16, 'build-time shell origins and degraded sitemap cache');
const shellOriginEnvNames = [
  'PUBLIC_BASE_URL', 'ALLOWED_ORIGINS', 'SITEMAP_ALLOWED_ORIGINS',
  'SUPABASE_URL', 'SUPABASE_ANON_KEY',
];
const oldShellOriginEnv = Object.fromEntries(
  shellOriginEnvNames.map((name) => [name, process.env[name]])
);
for (const name of shellOriginEnvNames) delete process.env[name];
const staleShell =
  '<html><head>' +
  '<link rel="canonical" href="https://za-shm.vercel.app/product/123"/>' +
  '<meta property="og:url" content="https://za-shm.vercel.app/product/123"/>' +
  '<meta property="og:image" content="https://za-shm.vercel.app/og-image.jpg"/>' +
  '<img src="https://ptegprcbtfylqhbnbkih.supabase.co/storage/v1/object/public/products/test.jpg"/>' +
  '<script type="application/ld+json" id="zashm-product-jsonld">' +
  '{"@context":"https://schema.org","offers":{"availability":"https://schema.org/InStock",' +
  '"url":"https://za-shm.vercel.app/product/123"}}</script>' +
  '</head></html>';
const shellOriginAssets = {
  async fetch(request) {
    const assetPath = new URL(request.url).pathname;
    if (assetPath === '/product/123/index.html' || assetPath === '/index.html') {
      return new Response(staleShell, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (assetPath === '/product/456/index.html') {
      return new Response(
        '<html><head>' +
          '<link rel="canonical" href="https://zashm.za-shm.workers.dev/product/456"/>' +
          '<meta property="og:url" content="https://zashm.za-shm.workers.dev/product/456"/>' +
          '<script type="application/ld+json" id="zashm-product-jsonld">' +
          '{"offers":{"url":"https://zashm.za-shm.workers.dev/product/456"}}</script>' +
          '</head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    if (assetPath === '/shop/index.html') {
      return new Response(
        '<html><head><link rel="canonical" href="https://za-shm.vercel.app/shop"/>' +
          '<meta property="og:url" content="https://za-shm.vercel.app/shop"/></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    return new Response('missing', { status: 404 });
  },
};
try {
  process.env.PUBLIC_BASE_URL = 'https://zashm.example';
  // A CORS-only storage origin must not become a rewrite target.
  process.env.ALLOWED_ORIGINS =
    'https://zashm.example, https://ptegprcbtfylqhbnbkih.supabase.co';
  // A future paid-domain cutover must keep the baked workers.dev origin in the
  // dedicated sitemap list so the Worker can rewrite it to the new canonical.
  process.env.SITEMAP_ALLOWED_ORIGINS =
    'https://zashm.example, https://zashm.za-shm.workers.dev';

  const rewrittenProduct = await handleRequest(
    new Request('https://zashm.example/product/123'),
    { ASSETS: shellOriginAssets }
  );
  const rewrittenProductBody = await rewrittenProduct.text();
  ok(rewrittenProductBody.includes('href="https://zashm.example/product/123"'),
    'product canonical is rewritten to the approved site origin');
  ok(!rewrittenProductBody.includes('za-shm.vercel.app'),
    'product metadata no longer advertises the build-time Vercel origin');
  ok(rewrittenProductBody.includes('https://ptegprcbtfylqhbnbkih.supabase.co/storage/v1/object/public/products/test.jpg'),
    'CORS-only Supabase image URLs are never rewritten');
  ok(rewrittenProductBody.includes('"availability":"https://schema.org/InStock"'),
    'schema.org URLs are never rewritten');

  const rewrittenShell = await handleRequest(
    new Request('https://zashm.example/'),
    { ASSETS: shellOriginAssets }
  );
  const rewrittenShellBody = await rewrittenShell.text();
  ok(rewrittenShellBody.includes('href="https://zashm.example/product/123"'),
    'SPA shells get the same canonical-origin rewrite');
  ok(rewrittenShellBody.includes('content="https://zashm.example/og-image.jpg"'),
    'social image URLs follow the approved origin too');
  ok(!rewrittenShellBody.includes('za-shm.vercel.app'),
    'SPA shells no longer advertise the build-time Vercel origin');

  const rewrittenShop = await handleRequest(
    new Request('https://zashm.example/shop'),
    { ASSETS: shellOriginAssets }
  );
  const rewrittenShopBody = await rewrittenShop.text();
  ok(rewrittenShopBody.includes('href="https://zashm.example/shop"'),
    '/shop serves its own generated shell instead of the root canonical');
  ok(!rewrittenShopBody.includes('za-shm.vercel.app'),
    '/shop metadata no longer advertises the build-time Vercel origin');

  const rewrittenTempShell = await handleRequest(
    new Request('https://zashm.example/product/456'),
    { ASSETS: shellOriginAssets }
  );
  const rewrittenTempBody = await rewrittenTempShell.text();
  ok(rewrittenTempBody.includes('href="https://zashm.example/product/456"'),
    'a baked workers.dev canonical is rewritten when its origin stays in SITEMAP_ALLOWED_ORIGINS');
  ok(rewrittenTempBody.includes('content="https://zashm.example/product/456"'),
    'the baked workers.dev og:url follows the same cutover rewrite');
  ok(rewrittenTempBody.includes('"url":"https://zashm.example/product/456"'),
    'Product JSON-LD follows the same cutover rewrite');
  ok(!rewrittenTempBody.includes('zashm.za-shm.workers.dev'),
    'no baked temporary origin survives the approved cutover');
} finally {
  for (const name of shellOriginEnvNames) {
    if (oldShellOriginEnv[name] === undefined) delete process.env[name];
    else process.env[name] = oldShellOriginEnv[name];
  }
}

const originalSitemapError = console.error;
const degradedErrors = [];
console.error = (...args) => degradedErrors.push(args.join(' '));
try {
  process.env.PUBLIC_BASE_URL = 'https://zashm.example';
  process.env.ALLOWED_ORIGINS = 'https://zashm.example';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test-key';

  const failedManifestAssets = {
    async fetch(request) {
      if (new URL(request.url).pathname === '/prerendered-products.json') {
        return new Response('missing', { status: 404 });
      }
      return new Response('unexpected', { status: 500 });
    },
  };
  const degraded = await handleRequest(
    new Request('https://zashm.example/api/sitemap'),
    { ASSETS: failedManifestAssets }
  );
  const degradedBody = await degraded.text();
  eq(degraded.status, 200, 'an unreadable manifest still yields a valid sitemap');
  ok((degraded.headers.get('Cache-Control') || '').includes('s-maxage=300'),
    'an unreadable manifest uses the short degraded cache');
  ok(degradedErrors.some((line) => line.includes('prerender manifest unavailable')),
    'an unreadable manifest is logged as a source failure');
  ok(!degradedBody.includes('<loc>https://zashm.example/product/'),
    'an unreadable manifest omits product URLs instead of guessing them');
} finally {
  console.error = originalSitemapError;
  for (const name of shellOriginEnvNames) {
    if (oldShellOriginEnv[name] === undefined) delete process.env[name];
    else process.env[name] = oldShellOriginEnv[name];
  }
}

section('9', 'Production fail-closed guard');
ok(productionConfigProblems({}).length === 0, 'a Worker without the Production flag has no Production guard');
const incompleteProd = productionConfigProblems({ [PRODUCTION_ENV_FLAG]: 'production' });
ok(incompleteProd.length > 0, 'an incomplete Production Worker is rejected');
ok(incompleteProd.some((line) => line.includes('VITE_SUPABASE_URL')), 'the missing Supabase URL is reported');
const badProject = productionConfigProblems({
  [PRODUCTION_ENV_FLAG]: 'production',
  VITE_SUPABASE_URL: `https://${STAGING_SUPABASE_REF}.supabase.co`,
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  SESSION_SECRET: 'session',
  PUBLIC_BASE_URL: 'https://zashm.example',
  ALLOWED_ORIGINS: 'https://zashm.example',
});
ok(badProject.some((line) => line.includes('not the Production Supabase project')), 'Staging Supabase cannot be used by Production');
ok(!productionConfigProblems({
  [PRODUCTION_ENV_FLAG]: 'production',
  VITE_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  SESSION_SECRET: 'session',
  PUBLIC_BASE_URL: 'https://zashm.example',
  ALLOWED_ORIGINS: 'https://zashm.example',
}).length, 'a complete Production environment passes the guard');
const blockedProd = await handleRequest(
  new Request('https://zashm.example/api/orders'),
  { [PRODUCTION_ENV_FLAG]: 'production' }
);
eq(blockedProd.status, 503, 'the guard blocks API requests before configuration is copied');
ok((blockedProd.headers.get('X-Robots-Tag') || '').includes('noindex'), 'guard response is private');
ok(!(await blockedProd.text()).includes('is missing'), 'guard response hides problem details');

const tempBase = {
  [PRODUCTION_ENV_FLAG]: 'production',
  VITE_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  SESSION_SECRET: 'session',
  ALLOWED_ORIGINS: 'https://zashm.example',
};
ok(productionConfigProblems({ ...tempBase, PUBLIC_BASE_URL: TEMP_WORKERS_DEV_ORIGIN })
  .some((line) => line.includes('workers.dev')),
'the temporary workers.dev origin stays blocked without the explicit opt-in flag');
ok(!productionConfigProblems({
  ...tempBase,
  ALLOWED_ORIGINS: TEMP_WORKERS_DEV_ORIGIN,
  PUBLIC_BASE_URL: TEMP_WORKERS_DEV_ORIGIN,
  [TEMP_WORKERS_DEV_FLAG]: '1',
}).length, 'the exact opted-in workers.dev origin passes the guard for local testing');
ok(productionConfigProblems({
  ...tempBase,
  PUBLIC_BASE_URL: `https://${STAGING_WORKER_HOST}`,
  [TEMP_WORKERS_DEV_FLAG]: '1',
}).some((line) => line.includes('workers.dev')),
'the Staging workers.dev host is never allowed by the temporary opt-in');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
