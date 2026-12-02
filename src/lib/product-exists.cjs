// Shared product-existence logic for the Vercel Routing Middleware.
//
// The storefront is a client-rendered SPA, so `/product/<unknown-id>` used to
// answer HTTP 200 with a "Product not found." screen (a soft 404). Search
// engines only see the status line, so this helper lets the middleware verify
// the id against `products_public` and answer a real 404.
//
// The check now runs for every product request, not only crawlers: a shopper
// who mistypes a product URL should also get an honest 404 instead of the SPA
// shell with a 200. The Worker and the Vercel middleware wrap this helper in a
// short-lived in-process cache so a live product is not re-queried on every
// view. Anything unexpected (missing env, timeout, DB error) fails open so a
// flaky dependency can never 404 a real product.
//
// This file is CommonJS on purpose: Vercel compiles `middleware.ts` to a
// CommonJS function, and a `require()` of an ES module crashes at runtime with
// ERR_REQUIRE_ESM. `scripts/test-routing.mjs` loads it through `createRequire`,
// the same way the other suites load the `/api` handlers.
'use strict';

const CRAWLER_PATTERN = /googlebot|google-inspectiontool|bingbot|bingpreview|yandex|duckduckbot|baiduspider|applebot|petalbot|slurp|seznam|sogou|qwantify|semrushbot|ahrefsbot|mj12bot|dotbot|facebookexternalhit|twitterbot|linkedinbot|pinterest|slackbot|telegrambot|whatsapp|embedly|discordbot|redditbot/i;

const PRODUCT_PATH = /^\/product\/([^/]+)\/?$/;
const NUMERIC_ID = /^[1-9]\d{0,18}$/;

function firstEnv(env, names) {
  for (const name of names) {
    const value = env?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function isCrawler(userAgent) {
  return typeof userAgent === 'string' && CRAWLER_PATTERN.test(userAgent);
}

function isProductId(value) {
  return typeof value === 'string' && NUMERIC_ID.test(value);
}

function productIdFromPath(pathname) {
  const match = PRODUCT_PATH.exec(typeof pathname === 'string' ? pathname : '');
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

// Returns true (exists), false (missing / malformed id) or null (unknown:
// configuration missing, network error, timeout). Callers must treat null as
// "let the request continue" rather than as a missing product.
async function checkProductExists(
  id,
  { env = process.env, fetchImpl = fetch, timeoutMs = 8000 } = {},
) {
  if (!isProductId(id)) return false;

  const supabaseUrl = firstEnv(env, ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'REACT_APP_SUPABASE_URL']);
  const anonKey = firstEnv(env, ['SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY', 'REACT_APP_SUPABASE_ANON_KEY']);
  if (!supabaseUrl || !anonKey) return null;

  let url;
  try {
    url = new URL('/rest/v1/products_public', supabaseUrl);
  } catch {
    return null;
  }
  url.searchParams.set('select', 'id');
  url.searchParams.set('id', `eq.${id}`);
  url.searchParams.set('limit', '1');

  try {
    const response = await fetchImpl(url, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      // Measured round trips to Supabase from the dev machine were 0.2–4.7s
      // with occasional spikes past 5s, which produced flaky fail-open 200s.
      // 8s keeps the check bounded without making a crawler 404 depend on the
      // developer's network; the Worker passes a shorter budget for shoppers.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const rows = await response.json();
    return Array.isArray(rows) ? rows.length > 0 : null;
  } catch {
    return null;
  }
}

/**
 * Small per-process cache around checkProductExists.
 *
 * Workers reuse an isolate for many requests, and Vercel's Node middleware
 * reuses a function instance. A positive answer is stable for a few minutes; a
 * missing id is cached briefly so a bot probing URLs cannot turn one 404 into a
 * database query every time. An unknown answer (Supabase down or slow) is not
 * cached for long and every caller still fails open.
 */
function createProductExistenceCache({
  ttlMs = 5 * 60 * 1000,
  missingTtlMs = 60 * 1000,
  unknownTtlMs = 10 * 1000,
  maxEntries = 500,
  now = Date.now,
} = {}) {
  const entries = new Map();
  const pending = new Map();

  const prune = () => {
    const time = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= time) entries.delete(key);
    }
    // Map preserves insertion order; drop the oldest entries when the cache is
    // still over the cap after expired rows have been removed.
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  return {
    async check(id, options = {}) {
      const key = String(id);
      const hit = entries.get(key);
      if (hit && hit.expiresAt > now()) return hit.exists;

      // One in-flight request per id: a burst of views for a cold product must
      // not become a burst of Supabase queries (which is exactly when the
      // dependency is slow and the timeout would fail open).
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;

      const promise = (async () => {
        try {
          const exists = await checkProductExists(id, options);
          entries.delete(key);
          entries.set(key, {
            exists,
            expiresAt: now() + (exists === true
              ? ttlMs
              : exists === false ? missingTtlMs : unknownTtlMs),
          });
          if (entries.size > maxEntries) prune();
          return exists;
        } finally {
          pending.delete(key);
        }
      })();
      pending.set(key, promise);
      return promise;
    },
    clear() {
      entries.clear();
      pending.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

async function buildNotFoundResponse(request, { fetchImpl = fetch } = {}) {
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=0, must-revalidate',
    'x-robots-tag': 'noindex, nofollow',
  };
  try {
    const page = await fetchImpl(new URL('/404.html', request.url));
    if (page.ok) {
      const body = await page.text();
      if (body) return new Response(body, { status: 404, headers });
    }
  } catch {
    /* fall through to the minimal page */
  }
  return new Response(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/>' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
      '<meta name="robots" content="noindex, nofollow"/><title>Page Not Found — ZASHM</title>' +
      '</head><body><h1>404</h1><p>This page could not be found.</p>' +
      '<p><a href="/">Return Home</a> · <a href="/shop">Browse Collection</a></p></body></html>',
    { status: 404, headers },
  );
}

module.exports = {
  createProductExistenceCache,
  isCrawler,
  isProductId,
  productIdFromPath,
  checkProductExists,
  buildNotFoundResponse,
};
