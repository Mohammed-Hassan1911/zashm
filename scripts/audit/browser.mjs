/**
 * Launch audit — real-browser pass over the responsive matrix.
 *
 *   BASE_URL=https://example.com node scripts/audit/browser.mjs
 *   BASE_URL=http://127.0.0.1:4321 VIEWPORTS=320,375,768,1440 node scripts/audit/browser.mjs
 *
 * Checks per viewport and route: horizontal overflow, tap targets, console and
 * page errors, failed/slow requests, LCP/CLS/FCP/TTFB, heading structure, image
 * alt text, fixed-action overlap, and unnamed interactive controls from the
 * accessibility tree. Screenshots go to AUDIT_OUT (default: OS temp dir) and
 * never leave the machine.
 *
 * Read-only. No logins, no mutations.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, evaluate, waitFor, sleep, VITALS_SCRIPT } from './lib/cdp.mjs';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:4321').replace(/\/$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '320,375,414,768,1024,1440')
  .split(',').map((n) => Number(n.trim())).filter(Boolean);
const PRODUCT_ID = process.env.PRODUCT_ID || '1796578839908853';
const OUT = process.env.AUDIT_OUT || mkdtempSync(path.join(tmpdir(), 'zashm-audit-shots-'));
const PORT = Number(process.env.AUDIT_CDP_PORT || 9444);
const MOBILE = (w) => w <= 768;

const ROUTES = [
  { path: '/', name: 'home' },
  { path: '/shop', name: 'shop' },
  { path: `/product/${PRODUCT_ID}`, name: 'product' },
  { path: '/cart', name: 'cart' },
  { path: '/checkout', name: 'checkout' },
  { path: '/wishlist', name: 'wishlist' },
  { path: '/track', name: 'track' },
  { path: '/admin', name: 'admin' },
  { path: '/this-page-does-not-exist', name: '404' },
];

mkdirSync(OUT, { recursive: true });

let pass = 0;
let fail = 0;
let warn = 0;
const failures = [];
function record(ok, label, detail) {
  if (ok) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok   ${label}`);
    return;
  }
  fail += 1;
  console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  failures.push(label + (detail ? ` — ${detail}` : ''));
}
function note(label) {
  warn += 1;
  console.log(`  warn ${label}`);
}

console.log(`\nLaunch audit — browser matrix`);
console.log(`  target ${BASE}`);
console.log(`  viewports ${VIEWPORTS.join(', ')} px`);
console.log(`  screenshots ${OUT}\n`);

const chrome = await launch({ port: PORT });
const { cdp } = chrome;

await Promise.all([
  cdp.send('Page.enable'),
  cdp.send('Runtime.enable'),
  cdp.send('Network.enable'),
  cdp.send('Log.enable'),
  cdp.send('Accessibility.enable'),
  cdp.send('Performance.enable'),
]);
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: VITALS_SCRIPT });

// Collected per navigation.
let net = { failed: [], bad: [], total: 0 };
let consoleErrors = [];
cdp.on('Network.loadingFailed', (p) => {
  if (p.errorText && !/ERR_ABORTED/.test(p.errorText)) net.failed.push(p.errorText);
});
cdp.on('Network.responseReceived', (p) => {
  net.total += 1;
  const status = p.response && p.response.status;
  const url = p.response && p.response.url;
  if (status >= 400) net.bad.push(`${status} ${url}`);
});
cdp.on('Runtime.exceptionThrown', (p) => {
  consoleErrors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text || 'exception');
});
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type !== 'error' && p.type !== 'assert') return;
  const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
  consoleErrors.push(text);
});
cdp.on('Log.entryAdded', (p) => {
  if (p.entry && p.entry.level === 'error') consoleErrors.push(p.entry.text);
});

const COLLECT = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  const body = document.body;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      && Number(s.opacity) > 0.05 && r.bottom > 0 && r.top < vh * 4;
  };
  const desc = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '')
    + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');

  // Horizontal overflow is a document-level property; list the first offenders
  // as diagnostics only (fixed marquees legitimately exceed the viewport).
  const overflow = de.scrollWidth - vw;
  const offenders = [];
  if (overflow > 1) {
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed') {
        offenders.push(desc(el) + ' right=' + Math.round(r.right));
        if (offenders.length >= 4) break;
      }
    }
  }

  const controls = [...document.querySelectorAll(
    'button, input:not([type=hidden]), select, textarea, [role=button], a[class*="btn"], a[class*="button"], .mobile-nav a, .mobile-nav button'
  )].filter(visible).filter((el) => !el.disabled && el.getAttribute('aria-hidden') !== 'true');
  const boxes = controls.map((el) => {
    const r = el.getBoundingClientRect();
    return { el, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  });
  // WCAG 2.2 SC 2.5.8 spacing exception: a sub-24px target passes when a 24px
  // circle centred on it does not intersect another target's circle.
  const small = boxes.filter((b) => Math.min(b.w, b.h) < 24).filter((b) =>
    boxes.some((o) => o !== b && Math.hypot(o.cx - b.cx, o.cy - b.cy) < 24)
  ).map((b) => desc(b.el));
  const under44 = boxes.filter((b) => b.w < 44 || b.h < 44).length;

  let minFont = 99;
  let tiny = 0;
  const root = document.querySelector('main') || body;
  for (const el of root.querySelectorAll('p, li, span, a, button, dd, dt, label, h1, h2, h3, h4')) {
    if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (!visible(el)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size < minFont) minFont = size;
    if (size < 12) tiny += 1;
  }

  const h1s = [...document.querySelectorAll('h1')].filter(visible).map((el) => el.textContent.trim().slice(0, 60));
  const imgsNoAlt = [...document.images].filter((img) => !img.hasAttribute('alt')).map((img) => img.currentSrc || img.src);
  const imgsBroken = [...document.images].filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.currentSrc || img.src);

  const dock = document.querySelector('.mobile-nav');
  const header = document.querySelector('.zashm-header, header');
  const fab = document.querySelector('.whatsapp-fab');
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
  let dockCovered = null;
  if (dock && visible(dock)) {
    const r = dock.getBoundingClientRect();
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), vw - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 0), vh - 1);
    const hit = document.elementFromPoint(cx, cy);
    dockCovered = !(hit && (dock === hit || dock.contains(hit)));
  }

  const vitals = window.__audit || { lcp: 0, cls: 0 };
  const nav = performance.getEntriesByType('navigation')[0];
  const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0;

  return {
    title: document.title,
    overflow,
    offenders,
    controls: controls.length,
    small: small.slice(0, 6),
    smallCount: small.length,
    under44,
    minFont: Math.round(minFont * 10) / 10,
    tiny,
    h1s,
    imgsNoAlt: imgsNoAlt.slice(0, 4),
    imgsNoAltCount: imgsNoAlt.length,
    imgsBroken: imgsBroken.slice(0, 4),
    dock: rect(dock),
    header: rect(header),
    fab: rect(fab),
    dockCovered,
    lcp: Math.round(vitals.lcp || 0),
    cls: Math.round((vitals.cls || 0) * 1000) / 1000,
    longTasks: vitals.longTasks || 0,
    fcp: Math.round(fcp),
    ttfb: nav ? Math.round(nav.responseStart) : 0,
  };
})()`;

async function setViewport(width) {
  const height = width <= 480 ? 812 : 900;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: width <= 480 ? 2 : 1,
    mobile: MOBILE(width),
    screenWidth: width,
    screenHeight: height,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', {
    enabled: MOBILE(width),
    maxTouchPoints: MOBILE(width) ? 5 : 1,
  });
  return height;
}

async function navigate(urlPath) {
  net = { failed: [], bad: [], total: 0 };
  consoleErrors = [];
  await cdp.send('Page.navigate', { url: BASE + urlPath });
  await waitFor(cdp, 'document.readyState === "complete"', `load ${urlPath}`, 25000);
  // The branded 404 is a static document without the SPA root.
  const mounted = await evaluate(cdp, 'Boolean(document.querySelector("#root") && document.querySelector("#root").children.length > 0)');
  if (!mounted) {
    await waitFor(cdp, 'document.body && document.body.textContent.trim().length > 20', `content ${urlPath}`, 10000);
  }
  await sleep(1800); // LCP/CLS settle; also lets lazy chunks arrive
}

async function axUnnamed() {
  const tree = await cdp.send('Accessibility.getFullAXTree');
  const interactive = new Set(['button', 'link', 'textbox', 'checkbox', 'combobox', 'radio', 'switch', 'tab', 'menuitem', 'searchbox']);
  const unnamed = [];
  const unnamedImages = [];
  for (const node of tree.nodes || []) {
    if (node.ignored) continue;
    const role = node.role && node.role.value;
    const name = (node.name && node.name.value) || '';
    if (interactive.has(role) && !name.trim()) unnamed.push(role);
    if (role === 'image' && !name.trim()) unnamedImages.push(role);
  }
  return { unnamed, unnamedImages };
}

// One reduced-motion probe: promotional motion must stand still.
async function reducedMotionProbe() {
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await navigate('/');
  const result = await evaluate(cdp, `(() => {
    const moving = [...document.querySelectorAll('body *')].filter((el) => {
      const s = getComputedStyle(el);
      if (s.animationName === 'none' || parseFloat(s.animationDuration) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).slice(0, 3).map((el) => el.className);
    const track = document.querySelector('.free-shipping-track, .marquee-track');
    return {
      moving,
      trackAnimation: track ? getComputedStyle(track).animationName : null,
    };
  })()`);
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  return result;
}

for (const width of VIEWPORTS) {
  console.log(`\n[viewport ${width}px]`);
  const height = await setViewport(width);

  for (const route of ROUTES) {
    let data;
    try {
      await navigate(route.path);
      data = await evaluate(cdp, COLLECT);
    } catch (error) {
      record(false, `${width}px ${route.name} rendered`, error.message);
      continue;
    }

    const tag = `${width}px ${route.name}`;
    const expected404 = route.name === '404';

    record(data.overflow <= 1, `${tag} has no horizontal scroll`, `overflow ${data.overflow}px${data.offenders.length ? ` (${data.offenders.join(', ')})` : ''}`);
    record(data.smallCount === 0, `${tag} has no sub-24px control`, `${data.smallCount}: ${data.small.join(', ')}`);
    if (data.under44 > 0) note(`${tag}: ${data.under44} control(s) under 44px`);
    if (data.minFont < 12) note(`${tag}: text as small as ${data.minFont}px (${data.tiny} node(s))`);

    record(data.h1s.length === 1, `${tag} has exactly one h1`, `${data.h1s.length}: ${data.h1s.join(' | ')}`);
    record(data.imgsNoAltCount === 0, `${tag} images have alt attributes`, `${data.imgsNoAltCount}: ${data.imgsNoAlt.join(', ')}`);
    record(data.imgsBroken.length === 0, `${tag} images load`, data.imgsBroken.join(', '));

    // The 404 route is *supposed* to answer 404 and log a resource error; only
    // its neighbours must be clean.
    const routeConsole = expected404
      ? consoleErrors.filter((entry) => !/status of 404|Failed to load resource/i.test(entry))
      : consoleErrors;
    record(routeConsole.length === 0, `${tag} has no console/page errors`, routeConsole.slice(0, 3).join(' | '));
    const realBad = net.bad
      .filter((entry) => !/ 401 /.test(entry) && !/\/api\/auth\//.test(entry))
      .filter((entry) => !(expected404 && entry.includes(route.path)));
    record(realBad.length === 0, `${tag} has no 4xx/5xx responses`, realBad.slice(0, 4).join(', '));
    record(net.failed.filter((e) => !/ERR_ABORTED|ERR_BLOCKED/.test(e)).length === 0,
      `${tag} has no failed requests`, net.failed.slice(0, 4).join(', '));

    record(data.cls <= 0.1, `${tag} CLS <= 0.1`, `CLS ${data.cls}`);
    if (data.lcp > 2500) note(`${tag}: LCP ${data.lcp}ms (lab, cold cache)`);
    if (data.ttfb > 800) note(`${tag}: TTFB ${data.ttfb}ms`);

    if (route.name === '404') {
      record(/404/.test(data.title) || /not found/i.test(data.title), `${tag} title says 404`, data.title);
    }
    if (route.name === 'home') {
      record(data.dock ? data.dock.height <= 90 : true, `${tag} dock is compact`, data.dock ? `${Math.round(data.dock.height)}px` : 'no dock');
      if (MOBILE(width)) {
        record(Boolean(data.dock), `${tag} dock is present`, 'missing');
        record(data.dockCovered === false, `${tag} dock is not covered`, String(data.dockCovered));
        if (data.dock && data.header) {
          record(data.dock.top >= data.header.bottom - 1, `${tag} dock and header do not overlap`,
            `dock ${Math.round(data.dock.top)} header ${Math.round(data.header.bottom)}`);
        }
        if (data.fab && data.dock) {
          record(data.fab.bottom <= data.dock.top + 1, `${tag} WhatsApp sits above the dock`,
            `fab ${Math.round(data.fab.bottom)} dock ${Math.round(data.dock.top)}`);
        }
      } else {
        record(!data.dock || data.dock.width === 0, `${tag} dock is hidden on desktop`, 'still visible');
      }
    }

    try {
      const ax = await axUnnamed();
      record(ax.unnamed.length === 0, `${tag} interactive controls are named`, ax.unnamed.slice(0, 5).join(', '));
      if (ax.unnamedImages.length) note(`${tag}: ${ax.unnamedImages.length} image(s) without an accessible name`);
    } catch (error) {
      note(`${tag}: accessibility tree unavailable (${error.message})`);
    }

    if (route.name === 'home' || route.name === 'product') {
      const file = path.join(OUT, `${width}-${route.name}.png`);
      try {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        writeFileSync(file, Buffer.from(shot.data, 'base64'));
      } catch { /* screenshots are evidence, not a gate */ }
    }
  }
}

// Reduced motion once, at the phone width where the ticker matters most.
console.log('\n[reduced motion]');
await setViewport(375);
{
  const probe = await reducedMotionProbe();
  record(probe.moving.length === 0, 'no animation runs under prefers-reduced-motion', probe.moving.join(', '));
  record(probe.trackAnimation === null || probe.trackAnimation === 'none',
    'the moving strip is static under reduced motion', String(probe.trackAnimation));
}

await chrome.close();

console.log(`\n${pass} passed, ${fail} failed${warn ? `, ${warn} warning(s)` : ''}`);
if (failures.length) console.log('\nFailures:\n' + failures.map((f) => `  - ${f}`).join('\n'));
console.log(`\nScreenshots: ${OUT}`);
process.exit(fail ? 1 : 0);
