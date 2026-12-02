/**
 * Launch audit — dependency-free load / soak probe.
 *
 *   BASE_URL=https://example.com node scripts/audit/load.mjs
 *   TARGET_URLS="/,/shop,/product/123" CONCURRENCY=50 DURATION=30 node scripts/audit/load.mjs
 *
 * Safety: refuses anything that is not localhost/127.0.0.1 unless ALLOW_REMOTE=1
 * is set explicitly. It is a read-only GET probe, but a storefront can still be
 * rate-limited, so run it against staging first and keep the duration modest.
 *
 * Thresholds (override with env):
 *   MAX_P95_MS=2000   MAX_ERROR_RATE=1   MIN_RPS=5
 */
const RAW_BASE = (process.env.BASE_URL || 'http://127.0.0.1:4321').replace(/\/$/, '');
const urls = (process.env.TARGET_URLS || `${RAW_BASE}/`)
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean)
  .map((u) => (u.startsWith('http') ? u : RAW_BASE + (u.startsWith('/') ? u : `/${u}`)));

const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 20));
const DURATION_S = Math.max(1, Number(process.env.DURATION || 10));
const RAMP_S = Math.max(0, Number(process.env.RAMP_S || 0));
const TIMEOUT_MS = Number(process.env.AUDIT_TIMEOUT_MS || 15000);
const MAX_P95 = Number(process.env.MAX_P95_MS || 2000);
const MAX_ERROR_RATE = Number(process.env.MAX_ERROR_RATE || 1);
const MIN_RPS = Number(process.env.MIN_RPS || 5);
const ALLOW_REMOTE = process.env.ALLOW_REMOTE === '1' || process.argv.includes('--allow-remote');

function isLocal(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

const remote = urls.filter((u) => !isLocal(u));
if (remote.length && !ALLOW_REMOTE) {
  console.error('Refusing remote load test:', remote.join(', '));
  console.error('Set ALLOW_REMOTE=1 (and prefer staging) if this is intended.');
  process.exit(2);
}

const { request } = await import(
  urls[0].startsWith('https:') ? 'node:https' : 'node:http'
);
const { Agent } = await import(
  urls[0].startsWith('https:') ? 'node:https' : 'node:http'
);

const agent = new Agent({ keepAlive: true, maxSockets: CONCURRENCY, maxFreeSockets: CONCURRENCY });

function once(url) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const finish = (status, bytes, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status,
        bytes,
        error,
        ms: Number(process.hrtime.bigint() - started) / 1e6,
      });
    };
    let req;
    try {
      req = request(url, {
        method: 'GET',
        agent,
        headers: { 'accept-encoding': 'gzip, br', 'user-agent': 'zashm-launch-audit/1.0' },
      }, (res) => {
        let bytes = 0;
        res.on('data', (chunk) => { bytes += chunk.length; });
        res.on('end', () => finish(res.statusCode || 0, bytes, null));
        res.on('error', (err) => finish(res.statusCode || 0, bytes, err.message));
      });
    } catch (error) {
      finish(0, 0, error.message);
      return;
    }
    const timer = setTimeout(() => {
      try { req.destroy(new Error('timeout')); } catch { /* ignore */ }
      finish(0, 0, 'timeout');
    }, TIMEOUT_MS);
    req.on('error', (error) => finish(0, 0, error.message));
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];

console.log(`\nLaunch audit — load probe`);
console.log(`  ${urls.length} URL(s), concurrency ${CONCURRENCY}, ${DURATION_S}s measured${RAMP_S ? `, ${RAMP_S}s ramp` : ''}`);
console.log(`  ${urls.slice(0, 5).join('  ')}${urls.length > 5 ? ' …' : ''}\n`);

// Warm-up: one request per URL so DNS/TLS/handshake does not distort the run.
await Promise.all(urls.map((u) => once(u)));

const samples = [];
const statuses = new Map();
const errors = new Map();
let bytes = 0;
const measureStart = Date.now();
const measureEnd = measureStart + DURATION_S * 1000;

async function worker(index) {
  if (RAMP_S > 0) {
    const delay = Math.round((RAMP_S * 1000 * index) / CONCURRENCY);
    if (delay) await sleep(delay);
  }
  let i = index;
  while (Date.now() < measureEnd) {
    const url = urls[i % urls.length];
    i += 1;
    const result = await once(url);
    if (Date.now() > measureEnd && result.ms > 0) { /* keep the last sample */ }
    samples.push(result.ms);
    bytes += result.bytes;
    const key = result.error ? `ERR ${result.error}` : String(result.status);
    if (result.error) errors.set(key, (errors.get(key) || 0) + 1);
    else statuses.set(key, (statuses.get(key) || 0) + 1);
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
agent.destroy();

const elapsed = (Date.now() - measureStart) / 1000;
samples.sort((a, b) => a - b);
const failureCount = [...errors.values()].reduce((a, b) => a + b, 0) +
  [...statuses.entries()].filter(([code]) => Number(code) >= 500 || code === '429').reduce((a, [, n]) => a + n, 0);
const errorRate = samples.length ? (failureCount / samples.length) * 100 : 100;
const rps = samples.length / elapsed;

const summary = {
  url: urls,
  concurrency: CONCURRENCY,
  durationSeconds: Number(elapsed.toFixed(2)),
  requests: samples.length,
  rps: Number(rps.toFixed(1)),
  bytes: bytes,
  p50: Math.round(pct(samples, 50)),
  p90: Math.round(pct(samples, 90)),
  p95: Math.round(pct(samples, 95)),
  p99: Math.round(pct(samples, 99)),
  max: Math.round(samples[samples.length - 1] || 0),
  errorRate: Number(errorRate.toFixed(2)),
  statuses: Object.fromEntries(statuses),
  errors: Object.fromEntries(errors),
};

console.log(`  requests      ${summary.requests} in ${summary.durationSeconds}s (${summary.rps}/s)`);
console.log(`  latency       p50 ${summary.p50}ms · p90 ${summary.p90}ms · p95 ${summary.p95}ms · p99 ${summary.p99}ms · max ${summary.max}ms`);
console.log(`  status        ${JSON.stringify(summary.statuses)}`);
if (Object.keys(summary.errors).length) console.log(`  errors        ${JSON.stringify(summary.errors)}`);
console.log(`  failed rate   ${summary.errorRate}%`);
console.log(`  transferred   ${(bytes / 1024 / 1024).toFixed(2)} MB`);

const checks = [
  ['p95 under budget', summary.p95 <= MAX_P95, `${summary.p95}ms > ${MAX_P95}ms`],
  ['error rate under budget', summary.errorRate <= MAX_ERROR_RATE, `${summary.errorRate}% > ${MAX_ERROR_RATE}%`],
  ['throughput above floor', summary.rps >= MIN_RPS, `${summary.rps}/s < ${MIN_RPS}/s`],
  ['no server errors', !Object.keys(summary.errors).length, JSON.stringify(summary.errors)],
  ['no 503/5xx in statuses', !Object.keys(statuses).some((code) => Number(code) >= 500), JSON.stringify(summary.statuses)],
];
console.log('');
let failed = 0;
for (const [label, ok, detail] of checks) {
  if (!ok) failed += 1;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
}
if (process.env.AUDIT_JSON === '1') console.log('\n' + JSON.stringify(summary));
console.log(`\n${checks.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
