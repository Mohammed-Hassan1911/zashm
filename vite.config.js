import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const SUPABASE_ORIGIN_PLACEHOLDER = '__ZASHM_SUPABASE_ORIGIN__';

// A separate Production artifact is built into `build-production`. The default
// stays `build/` so the Staging/Vercel pipeline is unchanged. Reject path-like
// values instead of letting an env typo write outside the project root.
const BUILD_DIR = process.env.ZASHM_BUILD_DIR || 'build';
if (!/^[A-Za-z0-9_-]+$/.test(BUILD_DIR)) {
  throw new Error('Invalid ZASHM_BUILD_DIR: use a plain directory name');
}

function supabaseOriginFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
        parsed.pathname === '/' && !parsed.search && !parsed.hash) return parsed.origin;
  } catch {
    /* invalid configuration is treated as no origin, never a Production fallback */
  }
  return '';
}

// Warm the TLS connection to Supabase before the first catalogue/image request.
// The product image is the LCP element on /product/:id and the products query is
// the first data request on every page, so a cold DNS+TLS handshake there costs
// hundreds of milliseconds on Slow 4G. The origin is read from the same env var
// the browser bundle uses, so no URL is hard-coded in the HTML.
function supabasePreconnect(url) {
  return {
    name: 'zashm-supabase-preconnect',
    transformIndexHtml(html) {
      if (!url) return html;
      let origin = '';
      try { origin = new URL(url).origin; } catch (e) { return html; }
      if (!origin) return html;
      // Preconnect warms TLS; dns-prefetch is a cheap fallback for browsers that
      // ignore preconnect or when the connection is not used immediately.
      const tag = `<link rel="dns-prefetch" href="${origin}"/>\n  <link rel="preconnect" href="${origin}" crossorigin/>`;
      return html.replace('</head>', `  ${tag}\n</head>`);
    },
  };
}

// `public/_headers` is an environment-neutral template. Fill its Supabase
// placeholder from the exact URL used for this build so the static CSP can
// never grant an unintended project (for example Production) to Staging assets.
function supabaseHeadersOrigin(origin, outDir) {
  let resolvedOut = outDir;
  const patch = () => {
    const file = resolvedOut && resolvedOut.startsWith('/') ? join(resolvedOut, '_headers') : join(process.cwd(), resolvedOut, '_headers');
    if (!existsSync(file)) return;
    const text = readFileSync(file, 'utf8');
    const next = text
      .split(SUPABASE_ORIGIN_PLACEHOLDER).join(origin)
      .replace("connect-src 'self'  ", "connect-src 'self' ");
    if (next !== text) writeFileSync(file, next, 'utf8');
  };
  return {
    name: 'zashm-supabase-headers',
    apply: 'build',
    configResolved(config) { resolvedOut = config.build.outDir || outDir; },
    // public/_headers can be copied by Vite after writeBundle; patch on both.
    writeBundle: patch,
    closeBundle: patch,
  };
}

// Temporary workers.dev launch: static HTML is served by Cloudflare Assets
// before the Worker runs, so the runtime noindex header alone cannot cover the
// storefront. Bake the same directive into the built shells and _headers for
// either Worker that sets ZASHM_STOREFRONT_NOINDEX=1 (Production and Staging).
function storefrontNoindexPlugin(enabled, outDir) {
  const directive = '<meta name="robots" content="noindex, nofollow, noarchive"/>';
  let resolvedOut = outDir;
  const patch = () => {
    if (!enabled) return;
    const root = resolvedOut && resolvedOut.startsWith('/') ? resolvedOut : join(process.cwd(), resolvedOut);
    for (const relative of ['index.html', 'shop/index.html']) {
      const file = join(root, relative);
      if (!existsSync(file)) continue;
      const text = readFileSync(file, 'utf8');
      const next = /<meta name="robots"/.test(text)
        ? text.replace(/<meta name="robots" content="[^"]*"\s*\/?>/, directive)
        : text.replace('</head>', `  ${directive}\n</head>`);
      if (next !== text) writeFileSync(file, next, 'utf8');
    }
    const headersFile = join(root, '_headers');
    if (!existsSync(headersFile)) return;
    const headers = readFileSync(headersFile, 'utf8');
    const marker = '# ZASHM_TEMP_STOREFRONT_NOINDEX';
    if (!headers.includes(marker)) {
      writeFileSync(headersFile,
        `${headers.trimEnd()}\n\n${marker}\n/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n`, 'utf8');
    }
  };
  return {
    name: 'zashm-storefront-noindex',
    apply: 'build',
    configResolved(config) { resolvedOut = config.build.outDir || outDir; },
    writeBundle: patch,
    closeBundle: patch,
  };
}

function siteOriginFromEnv(env) {
  const raw = env.PUBLIC_BASE_URL || env.VITE_PUBLIC_BASE_URL || 'https://za-shm.vercel.app';
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch {
    /* fall through to the known production origin */
  }
  return 'https://za-shm.vercel.app';
}

// Canonical/OG URLs must follow the deployment origin. The committed shell has
// a placeholder so no branch inherits the production domain; Vite replaces it
// from PUBLIC_BASE_URL at build time (default: the known production origin).
function siteOriginPlugin(origin) {
  return {
    name: 'zashm-site-origin',
    transformIndexHtml(html) {
      return String(html).split('PLACEHOLDER_SITE_ORIGIN').join(origin);
    },
  };
}

// `public/robots.txt` is copied verbatim by Vite. A separate Production build
// or a noindex-enabled Staging build must advertise its own deployment origin,
// never the old Vercel domain.
function robotsOriginPlugin(origin, enabled) {
  let outDir = BUILD_DIR;
  const patch = () => {
    if (!enabled) return;
    const file = outDir && outDir.startsWith('/') ? join(outDir, 'robots.txt') : join(process.cwd(), outDir, 'robots.txt');
    if (!existsSync(file)) return;
    const text = readFileSync(file, 'utf8');
    const next = text.split('https://za-shm.vercel.app').join(origin);
    if (next !== text) writeFileSync(file, next, 'utf8');
  };
  return {
    name: 'zashm-robots-origin',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir || outDir; },
    writeBundle: patch,
    closeBundle: patch,
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // A separate artifact must never inherit legacy REACT_APP_* values from a
  // local .env: those names can point at Staging even when VITE_* is set for
  // Production. Clear every ambient fallback for non-default build directories.
  const separateBuild = Boolean(process.env.ZASHM_BUILD_DIR);
  const buildEnv = separateBuild
    ? {
      ...env,
      REACT_APP_SUPABASE_URL: '',
      REACT_APP_SUPABASE_ANON_KEY: '',
      REACT_APP_GA_ID: '',
      SUPABASE_URL: '',
    }
    : env;
  // Keep the same precedence as configuredSupabaseOrigin() in worker.mjs so the
  // build-time _headers CSP and the request-time Worker CSP name one project.
  // Prefer process.env so explicit deploy/build commands can supply the URL even
  // when a separate Production artifact clears legacy REACT_APP_* file values.
  const supabaseUrl = process.env.VITE_SUPABASE_URL
    || process.env.REACT_APP_SUPABASE_URL
    || process.env.SUPABASE_URL
    || buildEnv.VITE_SUPABASE_URL
    || buildEnv.REACT_APP_SUPABASE_URL
    || buildEnv.SUPABASE_URL
    || '';
  const siteOrigin = process.env.PUBLIC_BASE_URL || process.env.VITE_PUBLIC_BASE_URL || siteOriginFromEnv(buildEnv);

  return {
    envPrefix: ['VITE_', 'REACT_APP_'],
    plugins: [
      react(),
      siteOriginPlugin(siteOrigin),
      robotsOriginPlugin(siteOrigin, separateBuild || process.env.ZASHM_STOREFRONT_NOINDEX === '1' || Boolean(process.env.PUBLIC_BASE_URL)),
      supabasePreconnect(supabaseUrl),
      supabaseHeadersOrigin(supabaseOriginFromUrl(supabaseUrl), BUILD_DIR),
      storefrontNoindexPlugin(
        process.env.ZASHM_STOREFRONT_NOINDEX === '1',
        BUILD_DIR
      ),
    ],
    esbuild: {
      loader: 'jsx',
      include: /src\/.*\.js$/,
      exclude: [],
    },
    // The project uses JSX inside .js files. The dependency scanner runs its
    // own esbuild pass, and without this it fails to parse the entry graph,
    // then re-optimizes dependencies mid-session (which can reload the page
    // with two React copies and blank the UI during repeated reloads).
    optimizeDeps: {
      esbuildOptions: {
        loader: { '.js': 'jsx' },
      },
    },
    define: {
      // Node test runners keep the Vercel fallback; the browser bundle gets
      // the origin chosen for this build so no legacy domain leaks into SEO.
      __ZASHM_SITE_ORIGIN__: JSON.stringify(siteOrigin),
      'import.meta.env.REACT_APP_SUPABASE_URL': JSON.stringify(buildEnv.REACT_APP_SUPABASE_URL || ''),
      'import.meta.env.REACT_APP_SUPABASE_ANON_KEY': JSON.stringify(buildEnv.REACT_APP_SUPABASE_ANON_KEY || ''),
      'import.meta.env.REACT_APP_GA_ID': JSON.stringify(buildEnv.REACT_APP_GA_ID || ''),
    },
    // `vercel dev` starts its own proxy on --listen and expects the dev
    // command to read the port it assigns through PORT. Without this, the
    // fixed `--port 3000` makes `vercel dev` wait for a port that never
    // opens (DEV_PORT_DETECTION_TIMED_OUT).
    server: {
      port: Number(process.env.PORT) || 3000,
      strictPort: true,
    },
    build: {
      outDir: BUILD_DIR,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('/node_modules/')) return undefined;
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'vendor-react';
            if (/\/node_modules\/(framer-motion|motion-dom|motion-utils)\//.test(id)) return 'vendor-motion';
            if (/\/node_modules\/@supabase\//.test(id)) return 'vendor-supabase';
            if (/\/node_modules\/lucide-react\//.test(id)) return 'vendor-icons';
            if (/\/node_modules\/(recharts|d3-[^/]+)\//.test(id)) return 'admin-charts';
            if (/\/node_modules\/papaparse\//.test(id)) return 'admin-csv';
            return undefined;
          },
        },
      },
    },
  };
});
