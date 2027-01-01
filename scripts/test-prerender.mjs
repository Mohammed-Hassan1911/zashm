/**
 * Product-page prerender.
 *
 * The prerendered file is the built SPA shell with product metadata, Product
 * JSON-LD and an LCP image preload injected. These tests lock the two things
 * that can actually break:
 *
 *   1. the shell stays a working SPA (`#root` + module script untouched);
 *   2. the injected values are correct and HTML/JSON-safe.
 *
 *   node scripts/test-prerender.mjs
 */
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyImageUrl } from '../src/lib/image-proxy.mjs';
import {
  absoluteImageUrl,
  baseUrlFromEnv,
  escapeHtml,
  loadCatalogue,
  renderProductHtml,
  renderShopHtml,
  prerenderCatalogue,
  writeProductManifest,
  writeProductPages,
  writeShopPage,
} from './prerender-products.mjs';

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

const ROOT = new URL('..', import.meta.url).pathname;
const origin = 'https://za-shm.vercel.app';
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

// A trimmed copy of the real built shell: the parts the injection touches.
const TEMPLATE = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="utf-8"/>',
  '  <title>ZASHM — Luxury Fashion</title>',
  '  <meta name="description" content="ZASHM — luxury fashion."/>',
  '  <meta name="robots" content="index, follow"/>',
  '  <link rel="canonical" href="https://za-shm.vercel.app/"/>',
  '  <meta property="og:type" content="website"/>',
  '  <meta property="og:site_name" content="ZASHM"/>',
  '  <meta property="og:title" content="ZASHM — Luxury Fashion"/>',
  '  <meta property="og:description" content="ZASHM — luxury fashion."/>',
  '  <meta property="og:url" content="https://za-shm.vercel.app/"/>',
  '  <meta property="og:image" content="https://za-shm.vercel.app/og-image.jpg"/>',
  '  <meta property="og:image:width" content="1200"/>',
  '  <meta property="og:image:height" content="630"/>',
  '  <meta property="og:image:alt" content="ZASHM — Luxury Fashion"/>',
  '  <meta name="twitter:card" content="summary_large_image"/>',
  '  <meta name="twitter:title" content="ZASHM — Luxury Fashion"/>',
  '  <meta name="twitter:description" content="ZASHM — luxury fashion."/>',
  '  <meta name="twitter:image" content="https://za-shm.vercel.app/og-image.jpg"/>',
  '  <meta name="twitter:image:alt" content="ZASHM — Luxury Fashion"/>',
  '  <link rel="preconnect" href="https://ptegprcbtfylqhbnbkih.supabase.co" crossorigin/>',
  '  <link rel="stylesheet" href="/assets/index-abc.css"/>',
  '</head>',
  '<body>',
  '  <div id="root"></div>',
  '  <script type="module" crossorigin src="/assets/index-abc.js"></script>',
  '</body>',
  '</html>',
].join('\n');

const PRODUCT = {
  id: '1794232720755261',
  name: 'Jacket',
  description: 'Structured wool jacket with a sculpted shoulder.',
  category: 'Outerwear',
  price: 2500,
  salePrice: 2000,
  stock: 9,
  sizes: ['M', 'L'],
  colors: ['Black', 'Burgundy'],
  variantStock: { 'M-Black': 2, 'L-Black': 1, 'L-Burgundy': 2 },
  images: ['https://ptegprcbtfylqhbnbkih.supabase.co/storage/v1/object/public/products/jacket.jpg'],
  sku: 'ZSH-JKT-1',
};

const jsonLdOf = (html) => {
  const match = /<script type="application\/ld\+json" id="zashm-product-jsonld">([\s\S]*?)<\/script>/.exec(html);
  return match ? JSON.parse(match[1]) : null;
};

console.log('\n[1] the prerendered file is still the SPA shell');
{
  const html = renderProductHtml(TEMPLATE, PRODUCT);
  ok(html, 'a product page is produced');
  ok(html.includes('<div id="root"></div>'), 'the React root is untouched');
  ok(html.includes('src="/assets/index-abc.js"'), 'the module entry still loads');
  ok(html.includes('<link rel="stylesheet" href="/assets/index-abc.css"/>'), 'styles are untouched');
  ok(html.includes('id="zashm-product-jsonld"'), 'the client and the prerender share one JSON-LD id');
  ok(html.startsWith('<!DOCTYPE html>'), 'doctype preserved');
}

console.log('\n[2] metadata matches what the SPA sets after mount');
{
  const html = renderProductHtml(TEMPLATE, PRODUCT);
  ok(html.includes('<title>Jacket — ZASHM</title>'), 'title');
  ok(html.includes('<meta name="description" content="Structured wool jacket with a sculpted shoulder."/>'), 'description');
  ok(html.includes('<link rel="canonical" href="https://za-shm.vercel.app/product/1794232720755261"/>'), 'canonical');
  ok(html.includes('<meta property="og:title" content="Jacket — ZASHM"/>'), 'og:title');
  ok(html.includes('<meta property="og:url" content="https://za-shm.vercel.app/product/1794232720755261"/>'), 'og:url');
  ok(html.includes('<meta property="og:image" content="https://ptegprcbtfylqhbnbkih.supabase.co/storage/v1/object/public/products/jacket.jpg"/>'), 'og:image');
  ok(html.includes('<meta property="og:image:alt" content="Jacket"/>'), 'og:image:alt');
  ok(!html.includes('og:image:width'), 'the site card dimensions are removed');
  ok(!html.includes('og:image:height'), 'the site card dimensions are removed');
  ok(html.includes('<meta name="twitter:image" content="https://ptegprcbtfylqhbnbkih.supabase.co/storage/v1/object/public/products/jacket.jpg"/>'), 'twitter:image');
  ok(html.includes('<meta name="robots" content="index, follow"/>'), 'robots stays indexable');
}

console.log('\n[3] the LCP image is discovered before the bundle runs');
{
  const html = renderProductHtml(TEMPLATE, PRODUCT);
  const preload = /<meta charset="utf-8"\/>\n\s*<link rel="preload" as="image" href="([^"]+)" fetchpriority="high"\/>/.exec(html);
  ok(preload, 'a preload link is injected right after the charset');
  eq(preload && preload[1], proxyImageUrl(PRODUCT.images[0], 'detail'),
    'it preloads the optimized edge version of the first product image');
  ok(html.indexOf('rel="preload"') < html.indexOf('rel="stylesheet"'), 'the preload comes before the stylesheet');
}

console.log('\n[4] Product structured data mirrors the storefront rules');
{
  const productHtml = renderProductHtml(TEMPLATE, PRODUCT);
  const data = jsonLdOf(productHtml);
  const canonical = /<link rel="canonical" href="([^"]+)"\s*\/?>/.exec(productHtml)?.[1];
  const ogUrl = /<meta property="og:url" content="([^"]+)"\s*\/?>/.exec(productHtml)?.[1];
  eq(canonical, 'https://za-shm.vercel.app/product/1794232720755261', 'canonical uses the base origin + product path');
  eq(ogUrl, canonical, 'prerendered og:url matches canonical');
  eq(data && data['@type'], 'Product', 'type');
  eq(data && data.name, 'Jacket', 'name');
  eq(data && data.offers.price, 2000, 'sale price is used when 0 < salePrice < price');
  eq(data && data.offers.priceCurrency, 'EGP', 'currency');
  eq(data && data.offers.availability, 'https://schema.org/InStock', 'variant stock makes it InStock');
  eq(data && data.offers.url, canonical, 'prerendered offer url matches canonical and og:url');
  eq(data && data.brand.name, 'ZASHM', 'brand');
  eq(data && data.sku, 'ZSH-JKT-1', 'sku');

  const noSale = jsonLdOf(renderProductHtml(TEMPLATE, { ...PRODUCT, salePrice: 0 }));
  eq(noSale && noSale.offers.price, 2500, 'salePrice 0 never becomes a free product');

  const tooHigh = jsonLdOf(renderProductHtml(TEMPLATE, { ...PRODUCT, salePrice: 9999 }));
  eq(tooHigh && tooHigh.offers.price, 2500, 'a sale price above price is ignored');

  const soldOut = jsonLdOf(renderProductHtml(TEMPLATE, {
    ...PRODUCT,
    variantStock: { 'M-Black': 0, 'L-Black': 0, 'L-Burgundy': 0 },
  }));
  eq(soldOut && soldOut.offers.availability, 'https://schema.org/OutOfStock', 'zero variant stock is OutOfStock');
}

console.log('\n[5] customer-controlled text cannot break the HTML or the JSON');
{
  const hostile = {
    ...PRODUCT,
    name: 'Silk <Abaya> & "Co"',
    description: 'Line one </script><img src=x onerror=alert(1)>',
  };
  const html = renderProductHtml(TEMPLATE, hostile);
  ok(html.includes('<title>Silk &lt;Abaya&gt; &amp; &quot;Co&quot; — ZASHM</title>'), 'title is escaped');
  ok(!html.includes('<img src=x onerror=alert(1)>'), 'no live markup from the description');
  const match = /<script type="application\/ld\+json" id="zashm-product-jsonld">([\s\S]*?)<\/script>/.exec(html);
  ok(match, 'the JSON-LD block is intact');
  ok(!match[1].includes('</script>'), 'the JSON payload cannot close the script tag');
  const data = JSON.parse(match[1]);
  eq(data.name, 'Silk <Abaya> & "Co"', 'the parsed name keeps the real characters');
  ok(match[1].includes('\\u003c'), 'angle brackets are unicode-escaped inside JSON');
}

console.log('\n[6] nothing unsafe gets a page');
{
  eq(renderProductHtml(TEMPLATE, { ...PRODUCT, id: 'abc' }), null, 'a non-numeric id is refused');
  eq(renderProductHtml(TEMPLATE, { ...PRODUCT, id: '../etc' }), null, 'a traversal id is refused');
  eq(renderProductHtml(TEMPLATE, { ...PRODUCT, id: '0' }), null, 'id 0 is refused');
  eq(renderProductHtml(TEMPLATE, { ...PRODUCT, active: false }), null, 'an inactive product is refused');
  eq(renderProductHtml('<html><head></head><body></body></html>', PRODUCT), null, 'a shell without #root is refused');

  const noImage = renderProductHtml(TEMPLATE, { ...PRODUCT, images: [], image: '' });
  ok(!noImage.includes('rel="preload"'), 'no preload without an image');
  ok(noImage.includes('<meta property="og:image" content="https://za-shm.vercel.app/og-image.jpg"/>'), 'the site card is kept as the fallback');
  ok(noImage.includes('og:image:width'), 'the site card dimensions are kept');
}

console.log('\n[7] files land at the path Vercel already serves');
{
  const dir = mkdtempSync(join(tmpdir(), 'zashm-prerender-'));
  try {
    const result = writeProductPages([PRODUCT, { ...PRODUCT, id: 'bad' }], TEMPLATE, { buildDir: dir });
    eq(result.written, 1, 'one page written');
    eq(result.skipped, ['bad'], 'the unsafe id is reported, not written');
    const file = join(dir, 'product', PRODUCT.id, 'index.html');
    ok(existsSync(file), 'build/product/<id>/index.html exists');
    ok(readFileSync(file, 'utf8').includes('<title>Jacket — ZASHM</title>'), 'the written file is the product page');
    eq(writeProductPages([], TEMPLATE, { buildDir: dir }).written, 0, 'an empty catalogue writes nothing');

    const plan = writeProductPages([{ ...PRODUCT, id: '123' }], TEMPLATE, { buildDir: dir, dryRun: true });
    eq(plan.written, 1, 'a dry run counts the page');
    ok(!existsSync(join(dir, 'product', '123')), 'a dry run writes nothing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[8] URLs and environment');
{
  eq(absoluteImageUrl('products/a.jpg', 'https://za-shm.vercel.app'), 'https://za-shm.vercel.app/products/a.jpg', 'relative image resolved against the site');
  eq(absoluteImageUrl('data:image/svg+xml;base64,AAAA'), '', 'a data URL is never preloaded');
  eq(absoluteImageUrl(''), '', 'empty stays empty');
  eq(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;', 'escape covers the five entities');
  eq(baseUrlFromEnv({ PUBLIC_BASE_URL: 'https://za-shm.vercel.app/' }), 'https://za-shm.vercel.app', 'trailing slash removed');
  eq(baseUrlFromEnv({}), 'https://za-shm.vercel.app', 'sane default');
}

console.log('\n[9] build wiring');
{
  const pkg = JSON.parse(read('package.json'));
  ok(pkg.scripts.build.includes('scripts/prerender-products.mjs'), 'npm run build prerenders');
  ok(pkg.scripts.test.includes('scripts/test-prerender.mjs'), 'this suite runs in npm test');

  const vercel = JSON.parse(read('vercel.json'));
  ok(!vercel.cleanUrls, 'routing config is unchanged (no cleanUrls)');
  ok((vercel.rewrites || []).some((r) => r.source === '/product/:path*' && r.destination === '/index.html'),
    'the SPA fallback rewrite still exists');

  const script = read('scripts/prerender-products.mjs');
  ok(!script.includes('SERVICE_ROLE'), 'the prerender never touches a service-role key');
  ok(!script.includes('loadExclusions'), 'live products are not filtered by the offline-backup exclusions');
  ok(!script.includes('EXCLUSIONS_FILE'), 'the exclusion file is never read');
  ok(!/CATALOGUE_SNAPSHOT|SKIP_CATALOGUE_FETCH|catalogue-snapshot/.test(script),
    'the prerender has no snapshot or skip-catalogue inputs');
  ok(script.includes("type: 'application/ld+json'") || script.includes('application/ld+json'), 'JSON-LD is emitted');
  ok(!Object.prototype.hasOwnProperty.call(pkg.scripts, 'catalogue:snapshot'),
    'the snapshot build script is gone');
  ok(!/catalogue-snapshot|CATALOGUE_SNAPSHOT|SKIP_CATALOGUE_FETCH/.test(pkg.scripts.build),
    'the standard build has no snapshot input');
  ok(!/catalogue-snapshot|CATALOGUE_SNAPSHOT|SKIP_CATALOGUE_FETCH/.test(pkg.scripts['build:production:ci']),
    'the CI build has no snapshot or offline-fetch input');
  ok(!/catalogue-snapshot|CATALOGUE_SNAPSHOT|SKIP_CATALOGUE_FETCH/.test(pkg.scripts['build:production:prep']),
    'the production prep build has no snapshot or offline-fetch input');
  ok(!vercel.buildCommand.includes('--stamp'), 'the Vercel build command no longer stamps a snapshot');
  ok(vercel.buildCommand.includes('scripts/resilience-sync.mjs --best-effort'),
    'the Vercel build still refreshes the image mirror best-effort');
}

console.log('\n[10] shop page has its own static metadata');
{
  const html = renderShopHtml(TEMPLATE, { baseUrl: origin });
  ok(html.includes('<title>Shop — ZASHM</title>'), 'shop title replaces the home title');
  ok(html.includes('<meta name="description" content="Browse the full ZASHM collection — premium clothing with delivery across Egypt."/>'),
    'shop description replaces the home description');
  ok(html.includes(`<link rel="canonical" href="${origin}/shop"/>`), 'canonical points at /shop');
  ok(html.includes(`<meta property="og:url" content="${origin}/shop"/>`), 'OG url points at /shop');
  ok(html.includes('<meta property="og:title" content="Shop — ZASHM"/>'), 'OG title is the shop title');
  ok(html.includes('<meta name="twitter:title" content="Shop — ZASHM"/>'), 'twitter title is the shop title');
  ok(!html.includes('application/ld+json'), 'no product JSON-LD leaks into the shop shell');
  ok(!html.includes('rel="preload" as="image"'), 'no product LCP preload leaks into the shop shell');
  ok(html.includes('<div id="root"></div>'), 'the React root is untouched');
  ok(html.includes('src="/assets/index-abc.js"'), 'the module entry still loads');
  ok(html.includes('<h1 style="font-size:28px'), 'a no-JS heading describes the page');
  const noindexHtml = renderShopHtml(TEMPLATE, {
    baseUrl: origin,
    robots: 'noindex, nofollow, noarchive',
  });
  ok(noindexHtml.includes('<meta name="robots" content="noindex, nofollow, noarchive"/>'),
    'temporary launch robots directive can replace the shop default');

  const dir = mkdtempSync(join(tmpdir(), 'zashm-shop-prerender-'));
  try {
    eq(writeShopPage(TEMPLATE, { buildDir: dir, baseUrl: origin }), true, 'shop page is written');
    ok(existsSync(join(dir, 'shop', 'index.html')), 'build/shop/index.html exists');
    eq(writeShopPage(TEMPLATE, { buildDir: dir, baseUrl: origin, dryRun: true }), true,
      'a dry run still reports the shop page');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[11] the sitemap manifest matches written product shells');
{
  const dir = mkdtempSync(join(tmpdir(), 'zashm-prerender-manifest-'));
  try {
    const result = writeProductPages([PRODUCT, { ...PRODUCT, id: '1794232720755262' }], TEMPLATE, { buildDir: dir });
    const manifest = writeProductManifest(result.ids, { buildDir: dir });
    eq(manifest.ids, ['1794232720755261', '1794232720755262'], 'manifest lists the ids that got shells');
    const file = join(dir, 'prerendered-products.json');
    ok(existsSync(file), 'build/prerendered-products.json exists');
    eq(JSON.parse(readFileSync(file, 'utf8')).ids, manifest.ids, 'the file is valid JSON');

    const skipped = writeProductPages([{ ...PRODUCT, id: 'bad' }], TEMPLATE, { buildDir: dir });
    eq(skipped.ids, [], 'a rejected product is not counted as written');
    const empty = writeProductManifest([], { buildDir: dir });
    eq(empty.ids, [], 'a genuinely empty catalogue publishes an empty manifest');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[12] a failed catalogue read never publishes an empty manifest');
{
  const env = {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'public-anon-test-key',
  };
  const dir = mkdtempSync(join(tmpdir(), 'zashm-prerender-outage-'));
  try {
    const failedFetch = await prerenderCatalogue(TEMPLATE, {
      buildDir: dir,
      env,
      fetchImpl: async () => { throw new Error('catalogue offline'); },
    });
    eq(failedFetch.available, false, 'a network failure is reported as unavailable');
    eq(failedFetch.reason, 'catalogue offline', 'the reason is preserved for the build log');
    eq(failedFetch.manifest, null, 'no manifest is returned');
    ok(!existsSync(join(dir, 'prerendered-products.json')), 'no empty manifest is published');
    ok(!existsSync(join(dir, 'product')), 'no product shells are written from a failed read');

    const skipped = await prerenderCatalogue(TEMPLATE, {
      buildDir: dir,
      env: {},
      fetchImpl: async () => { throw new Error('must not fetch without env'); },
    });
    eq(skipped.available, false, 'a missing configuration is reported as unavailable');
    ok(!existsSync(join(dir, 'prerendered-products.json')), 'missing configuration does not publish a manifest');

    const empty = await prerenderCatalogue(TEMPLATE, {
      buildDir: dir,
      env,
      fetchImpl: async () => new Response('[]', { status: 200 }),
    });
    eq(empty.available, true, 'a successful empty catalogue is available');
    eq(empty.manifest.ids, [], 'only a successful read may publish an empty manifest');
    ok(existsSync(join(dir, 'prerendered-products.json')), 'the successful empty manifest is present');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[13] legacy snapshot/skip inputs cannot bypass the live read');
{
  const dir = mkdtempSync(join(tmpdir(), 'zashm-prerender-snapshot-'));
  const snapshot = join(dir, 'catalogue.json');
  writeFileSync(snapshot, JSON.stringify([
    { id: 1795385879888720, name: 'Stale Snapshot Jacket', price: 100, images: [] },
    { id: 1795405822136272, name: 'Stale Snapshot Pants', price: 200, images: [] },
  ]), 'utf8');
  try {
    let fetched = 0;
    const env = {
      VITE_SUPABASE_URL: 'https://example.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'public-anon-test-key',
      // Both legacy inputs are still present in some old shell configs; they
      // must be ignored so a stale snapshot can never manufacture product pages.
      ZASHM_SKIP_CATALOGUE_FETCH: '1',
      ZASHM_CATALOGUE_SNAPSHOT: snapshot,
    };
    const loaded = await loadCatalogue({
      env,
      fetchImpl: async () => { fetched += 1; throw new Error('catalogue offline'); },
    });
    eq(loaded.available, false, 'an offline live read is still unavailable');
    eq(loaded.reason, 'catalogue offline', 'the live failure reason is reported');
    eq(loaded.products, [], 'no snapshot rows are used');
    eq(fetched, 1, 'the live public view is consulted despite legacy flags');

    const out = join(dir, 'out');
    const result = await prerenderCatalogue(TEMPLATE, {
      buildDir: out,
      env,
      fetchImpl: async () => { throw new Error('catalogue offline'); },
    });
    eq(result.available, false, 'prerender does not fall back to a snapshot');
    eq(result.ids, [], 'no stale product ids are rendered');
    ok(!existsSync(join(out, 'prerendered-products.json')), 'no manifest is published from a snapshot');
    ok(!existsSync(join(out, 'product')), 'no stale product shell is written from a snapshot');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[14] stale product shells are removed from a reused output directory');
{
  const dir = mkdtempSync(join(tmpdir(), 'zashm-prerender-stale-'));
  try {
    const first = writeProductPages(
      [PRODUCT, { ...PRODUCT, id: '1794232720755262' }],
      TEMPLATE,
      { buildDir: dir }
    );
    eq(first.ids, ['1794232720755261', '1794232720755262'], 'two initial shells are written');
    writeProductManifest(first.ids, { buildDir: dir });
    ok(existsSync(join(dir, 'product', '1794232720755261', 'index.html')), 'first shell exists');
    ok(existsSync(join(dir, 'product', '1794232720755262', 'index.html')), 'second shell exists');

    const dry = writeProductPages(
      [{ ...PRODUCT, id: '1794232720755262' }],
      TEMPLATE,
      { buildDir: dir, dryRun: true }
    );
    eq(dry.removed, [], 'a dry run removes nothing');
    ok(existsSync(join(dir, 'product', '1794232720755261', 'index.html')),
      'stale shell survives a dry run');

    const second = writeProductPages(
      [{ ...PRODUCT, id: '1794232720755262' }],
      TEMPLATE,
      { buildDir: dir }
    );
    eq(second.removed, ['1794232720755261'], 'the deleted product shell is removed');
    ok(!existsSync(join(dir, 'product', '1794232720755261')),
      'the stale product directory is gone');
    ok(existsSync(join(dir, 'product', '1794232720755262', 'index.html')),
      'the live product shell survives');
    const manifest = writeProductManifest(second.ids, { buildDir: dir });
    eq(manifest.ids, ['1794232720755262'], 'the manifest only lists the live product');

    const emptied = writeProductPages([], TEMPLATE, { buildDir: dir });
    eq(emptied.removed, ['1794232720755262'], 'an empty live catalogue removes every old shell');
    ok(!existsSync(join(dir, 'product', '1794232720755262')), 'no product shells remain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\n[15] snapshot artefacts are gone from the repository');
{
  for (const file of [
    'config/catalogue-snapshot.json',
    'public/catalog-snapshot.json',
    'scripts/catalogue-snapshot.mjs',
    'scripts/resilience-exclude.json',
  ]) {
    ok(!existsSync(join(ROOT, file)), `${file} is removed`);
  }
  const sync = read('scripts/resilience-sync.mjs');
  ok(!/catalog-snapshot|catalogue-snapshot|SNAPSHOT_FILE|loadExclusions|filterExcluded|--skip-catalog|--stamp/.test(sync),
    'the resilience sync has no snapshot, exclusion, or stamp path');
  ok(!sync.includes('--skip-images'), 'the image-only mirror has no obsolete skip-images flag');
  ok(sync.includes('public/media'), 'the image mirror remains');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
