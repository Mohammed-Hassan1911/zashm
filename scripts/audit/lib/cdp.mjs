/**
 * Minimal, dependency-free Chrome DevTools Protocol client for the launch audit.
 *
 * Node 22+ ships a global WebSocket; Chrome ships with every developer machine
 * and with Playwright/Puppeteer caches. Nothing is added to package.json.
 *
 *   import { launch, connect, evaluate, waitFor, sleep } from './lib/cdp.mjs';
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
        return;
      }
      if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error('CDP socket closed'));
      this.pending.clear();
    });
  }

  async open() {
    if (this.ws.readyState === 1) return this;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP socket did not open')), 15000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket error')); }, { once: true });
    });
    return this;
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
    return this;
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, Number(process.env.AUDIT_CDP_TIMEOUT_MS || 45000));
      timer.unref?.();
    });
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;

  const homes = [
    path.join(process.env.HOME || '', 'Library', 'Caches', 'ms-playwright'),
    path.join(process.env.HOME || '', '.cache', 'ms-playwright'),
    path.join(process.env.HOME || '', '.cache', 'puppeteer'),
  ];
  for (const home of homes) {
    if (!home || !existsSync(home)) continue;
    for (const found of walk(home, 7)) return found;
  }
  return null;
}

function walk(dir, depth) {
  if (depth <= 0) return [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, depth - 1));
    else if (/^(Google Chrome for Testing|chrome|headless_shell|Chromium)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * Start headless Chrome and connect to its first page target.
 * Returns { cdp, proc, profileDir, close() }.
 */
export async function launch({ port = 9333, headless = true, args = [] } = {}) {
  if (typeof WebSocket === 'undefined') {
    throw new Error(`Node ${process.version} has no global WebSocket (needs Node 22+)`);
  }
  const executablePath = findChrome();
  if (!executablePath) throw new Error('No Chrome/Chromium found; set CHROME_PATH');
  const profileDir = mkdtempSync(path.join(tmpdir(), 'zashm-audit-'));
  const proc = spawn(executablePath, [
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--no-sandbox',
    headless ? '--headless=new' : '--headless=false',
    ...args,
    'about:blank',
  ], { stdio: 'ignore' });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  let version = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/json/version`);
      if (res.ok) { version = await res.json(); break; }
    } catch { /* not up yet */ }
    await sleep(150);
  }
  if (!version) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    throw new Error(`Chrome did not expose CDP on ${port}`);
  }

  // Prefer an explicit page target so the audit never attaches to the browser
  // endpoint (which cannot navigate).
  let page = null;
  const pageDeadline = Date.now() + 10000;
  while (Date.now() < pageDeadline) {
    try {
      const res = await fetch(`${base}/json/list`);
      const targets = await res.json();
      page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
      if (page) break;
    } catch { /* retry */ }
    await sleep(120);
  }
  if (!page) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    throw new Error('Chrome exposed no page target');
  }

  const cdp = await new Cdp(page.webSocketDebuggerUrl).open();

  return {
    cdp,
    proc,
    profileDir,
    async close() {
      try { cdp.close(); } catch { /* ignore */ }
      await sleep(120);
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      await sleep(250);
      if (proc.exitCode === null) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
      try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

export function evaluate(cdp, expression) {
  return cdp
    .send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    .then((result) => {
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text ||
            'evaluate threw'
        );
      }
      return result.result?.value;
    });
}

export async function waitFor(cdp, expression, label, timeoutMs = 15000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evaluate(cdp, expression);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label} (last: ${JSON.stringify(last)})`);
}

// Installed before every document so LCP/CLS survive the SPA boot.
export const VITALS_SCRIPT = `
(() => {
  window.__audit = { lcp: 0, lcpEl: '', cls: 0, longTasks: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.startTime >= window.__audit.lcp) {
          window.__audit.lcp = entry.startTime;
          window.__audit.lcpEl = entry.element ? (entry.element.tagName + '.' + entry.element.className) : '';
        }
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__audit.cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => { window.__audit.longTasks += list.getEntries().length; })
      .observe({ type: 'longtask', buffered: true });
  } catch (e) {}
})();
`;
