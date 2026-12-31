'use strict';

/**
 * ZASHM server-side security library (Vercel serverless functions).
 *
 * Server secrets (never sent to the browser):
 *   SUPABASE_SERVICE_ROLE_KEY  - database admin access (service role)
 *   SESSION_SECRET             - HMAC secret for session + tracking tokens
 *   TELEGRAM_BOT_TOKEN         - Telegram bot token (rotated; old one is compromised)
 *   TELEGRAM_CHAT_ID           - Telegram chat that receives order notifications
 *   ALLOWED_ORIGINS            - optional CSV of allowed browser origins for CORS
 *
 * Public (safe to expose): SUPABASE_URL / REACT_APP_SUPABASE_URL, anon key (client only).
 */

const crypto = require('crypto');
const net = require('net');

// ─── CONFIG ──────────────────────────────────────────────────────────────────

function env(name) {
  const v = process.env[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : '';
}

// These Production constants mirror src/lib/production-env.mjs. They are used
// only to fail closed inside the API layer; non-Production runtimes keep the
// historical fallback below so Development, Testing and Staging are unchanged.
const PRODUCTION_ENV_FLAG = 'ZASHM_ENVIRONMENT';
const PRODUCTION_ENV_VALUE = 'production';
const TEMP_WORKERS_DEV_ORIGIN = 'https://zashm.za-shm.workers.dev';
const TEMP_WORKERS_DEV_FLAG = 'ZASHM_TEMP_WORKERS_DEV';
const STAGING_WORKER_HOST = 'zashm-staging.za-shm.workers.dev';
const STAGING_SUPABASE_REF = 'sfenutmgfawuhmvwkmhv';
const LEGACY_FALLBACK_ORIGINS =
  'https://za-shm.vercel.app,http://localhost:3000,http://127.0.0.1:3000';

function getSupabaseUrl() {
  return env('SUPABASE_URL') || env('REACT_APP_SUPABASE_URL');
}

function requireSecret(name) {
  const v = env(name);
  if (!v) throw new Error(`Server is not configured: missing ${name}`);
  return v;
}

const PUBLIC_BASE_URL = () => env('PUBLIC_BASE_URL') || 'https://za-shm.vercel.app';

// ─── SUPABASE (SERVICE ROLE) ────────────────────────────────────────────────

let _supabaseAdmin = null;
function supabaseAdmin() {
  if (_supabaseAdmin) return _supabaseAdmin;
  const { createClient } = require('@supabase/supabase-js');
  const url = getSupabaseUrl();
  const key = requireSecret('SUPABASE_SERVICE_ROLE_KEY');
  if (!url) throw new Error('Server is not configured: missing SUPABASE URL');
  _supabaseAdmin = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _supabaseAdmin;
}

// ─── HTTP HELPERS ────────────────────────────────────────────────────────────

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // Authenticated/admin responses must never be cached by a browser or proxy.
  // Setting it here covers every route, including error responses.
  try {
    if (typeof res.getHeader !== 'function' || !res.getHeader('Cache-Control')) {
      res.setHeader('Cache-Control', 'no-store');
    }
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.end(JSON.stringify(body));
}

/**
 * Log an operational failure without ever writing a raw driver message, stack,
 * PII or secret to the server log. The label is fixed by the caller, the error
 * type is bounded, and an optional caller-supplied detail is sanitised to one
 * short line. Database error codes are useful for triage and are safe to keep.
 */
function safeLogError(label, err, detail) {
  const fixedLabel = safeLineText(label, 80) || 'Server error';
  const name = safeLineText(err && err.name, 80) || 'Error';
  const code = safeLineText(err && err.code, 64);
  const extra = safeLineText(detail, 160);
  const parts = [`ZASHM ${fixedLabel}`, name];
  if (code) parts.push(`code=${code}`);
  if (extra) parts.push(extra);
  console.error(parts.join(' | '));
}

function isProductionRuntime() {
  return env(PRODUCTION_ENV_FLAG) === PRODUCTION_ENV_VALUE;
}

function normalizedHttpsOrigin(value) {
  if (typeof value !== 'string' || !value.trim() || /\*/.test(value)) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || url.port) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isLoopbackHost(host) {
  const value = host.toLowerCase();
  if (value === 'localhost' || value.endsWith('.localhost') ||
      value === '0' || value === '0.0.0.0' ||
      /^127(?:\.\d{1,3}){3}$/.test(value)) return true;
  const ipv6 = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  return ipv6 === '::1' || ipv6 === '0:0:0:0:0:0:0:1' ||
    /^::ffff:(?:127(?:\.\d{1,3}){3}|7f00:[0-9a-f]{1,4})$/i.test(ipv6);
}

/**
 * Production-only second line of defence. Even if the Worker guard is skipped,
 * a missing, malformed or known-retired allow-list yields no grant at all.
 */
function productionAllowedOrigins() {
  const raw = env('ALLOWED_ORIGINS');
  if (!raw) return [];
  const entries = raw.split(',').map((s) => s.trim());
  if (!entries.length || entries.some((entry) => !entry)) return [];

  const origins = [];
  // Read this flag exactly as the Production guard does: a padded value must
  // not make the API layer more permissive than the Worker gate.
  const tempAllowed = process.env[TEMP_WORKERS_DEV_FLAG] === '1';
  for (const entry of entries) {
    const origin = normalizedHttpsOrigin(entry);
    if (!origin) return [];
    const host = new URL(origin).hostname.toLowerCase();
    if (host.endsWith('.')) return [];
    if (host === 'za-shm.vercel.app' || host.endsWith('.vercel.app')) return [];
    if (isLoopbackHost(host)) return [];
    if (host.includes(STAGING_SUPABASE_REF) || host.includes(STAGING_WORKER_HOST)) return [];
    if (host.endsWith('.workers.dev')) {
      if (origin !== TEMP_WORKERS_DEV_ORIGIN || !tempAllowed) return [];
    }
    origins.push(origin);
  }

  const publicOrigin = normalizedHttpsOrigin(env('PUBLIC_BASE_URL'));
  if (!publicOrigin || !origins.includes(publicOrigin)) return [];
  return origins;
}

function configuredAllowedOrigins() {
  if (isProductionRuntime()) return productionAllowedOrigins();
  return (env('ALLOWED_ORIGINS') || LEGACY_FALLBACK_ORIGINS)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return null;
  return configuredAllowedOrigins().includes(origin) ? origin : null;
}

function applyCors(req, res) {
  const origin = getAllowedOrigin(req);
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-CSRF-Token');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

function handleOptions(req, res) {
  applyCors(req, res);
  res.statusCode = 204;
  res.end();
}

// ─── COOKIES + CSRF ──────────────────────────────────────────────────────────
// The admin session lives in an HttpOnly, Secure, SameSite=Strict cookie so
// JavaScript — and therefore XSS — cannot read or exfiltrate it. A companion
// non-HttpOnly `zashm_csrf` cookie implements the double-submit check: unsafe
// requests must echo its value in X-CSRF-Token. SameSite=Strict already blocks
// cross-site sends in modern browsers; CSRF + Origin are defence in depth.
const SESSION_COOKIE = 'zashm_session';
const CSRF_COOKIE = 'zashm_csrf';
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours (was 8)

function parseCookies(req) {
  const out = {};
  const raw = req && req.headers && req.headers.cookie;
  if (typeof raw !== 'string' || !raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    try { value = decodeURIComponent(value); } catch (e) { /* keep raw */ }
    out[key] = value;
  }
  return out;
}

function appendSetCookie(res, cookie) {
  if (typeof res.appendHeader === 'function') {
    res.appendHeader('Set-Cookie', cookie);
    return;
  }
  let prev = null;
  try { prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : null; } catch (e) { prev = null; }
  const list = prev ? (Array.isArray(prev) ? prev.slice() : [prev]) : [];
  list.push(cookie);
  res.setHeader('Set-Cookie', list);
}

function cookieAttrs(maxAgeSeconds) {
  return `Path=/; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

function setSessionCookie(res, token, ttlMs = SESSION_TTL_MS) {
  appendSetCookie(
    res,
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs(ttlMs / 1000)}; HttpOnly`
  );
}

function setCsrfCookie(res, token, ttlMs = SESSION_TTL_MS) {
  // Deliberately NOT HttpOnly: the SPA must read it to echo X-CSRF-Token.
  appendSetCookie(
    res,
    `${CSRF_COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs(ttlMs / 1000)}`
  );
}

function clearSessionCookie(res) {
  appendSetCookie(res, `${SESSION_COOKIE}=; ${cookieAttrs(0)}; HttpOnly`);
}

function clearCsrfCookie(res) {
  appendSetCookie(res, `${CSRF_COOKIE}=; ${cookieAttrs(0)}`);
}

function safeEqualText(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function requestOriginAllowed(req) {
  // Safe reads stay permissive (including plain HTTP clients and health checks).
  // Any state-changing request must name an allowed Origin: an absent Origin is
  // no longer a pass for cookie-authenticated or Bearer admin/session calls.
  if (!isUnsafeMethod(req)) return true;
  const origin = req && req.headers && req.headers.origin;
  if (typeof origin !== 'string' || !origin || origin.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(origin)) {
    return false;
  }
  return getAllowedOrigin(req) === origin;
}

/**
 * Shared CSRF guard for PUBLIC state-changing endpoints (guest checkout,
 * reviews, coupon validation, client error reports). Those routes have no
 * session cookie, so requirePerm()/CSRF double-submit does not cover them —
 * the Origin allow-list is the only thing that stops a third-party page from
 * posting on a visitor's behalf. Returns true when the request may continue;
 * otherwise writes a 403 and returns false.
 */
function enforceMutationOrigin(req, res) {
  if (requestOriginAllowed(req)) return true;
  json(res, 403, { error: 'Request origin is not allowed' });
  return false;
}

function csrfHeaderValid(req) {
  const cookies = parseCookies(req);
  const cookieToken = cookies[CSRF_COOKIE] || '';
  const headerToken = req.headers && req.headers['x-csrf-token'];
  return safeEqualText(cookieToken, headerToken);
}

function isUnsafeMethod(req) {
  const m = String((req && req.method) || 'GET').toUpperCase();
  return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

function newCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    // A cross-site <form> can POST with text/plain or x-www-form-urlencoded but
    // cannot set application/json without a CORS preflight (which the Origin
    // allow-list rejects). Refuse those content types here so the public POST
    // routes cannot be driven by a drive-by form. A missing Content-Type is
    // tolerated for internal/server callers; an explicitly non-JSON one is not.
    const contentType = String((req && req.headers && req.headers['content-type']) || '').toLowerCase();
    if (contentType && !contentType.startsWith('application/json')) {
      reject(
        Object.assign(
          new Error('Content-Type must be application/json'),
          { status: 415 }
        )
      );
      return;
    }

    let size = 0;
    let rejected = false;
    const chunks = [];

    req.on('data', (chunk) => {
      if (rejected) return;

      size += chunk.length;

      if (size > maxBytes) {
        rejected = true;
        chunks.length = 0;

        reject(
          Object.assign(
            new Error('Payload too large'),
            { status: 413 }
          )
        );

        // نوقف استقبال البيانات دون تدمير الاتصال بالكامل.
        req.resume();
        return;
      }

      chunks.push(chunk);
    });

    req.on('end', () => {
      if (rejected) return;

      if (!chunks.length) {
        resolve({});
        return;
      }

      try {
        resolve(
          JSON.parse(Buffer.concat(chunks).toString('utf8'))
        );
      } catch {
        reject(
          Object.assign(
            new Error('Invalid JSON body'),
            { status: 400 }
          )
        );
      }
    });

    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

const MAX_IP_HEADER_CHARS = 64; // longer than any IPv6 literal; blocks header floods

/** Only a single, syntactically valid IP literal may influence rate-limit keys.
 * Lists, hostnames, control characters and oversized values are ignored so a
 * malformed address cannot mint an unbounded bucket. */
function validIpLiteral(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_IP_HEADER_CHARS) return null;
  if (/[\s,\x00-\u001f\u007f]/.test(value)) return null;
  return net.isIP(value) === 0 ? null : value;
}

function clientIp(req) {
  // The socket address is set by the runtime, not by the caller. The Worker
  // adapter copies Cloudflare's trusted connecting IP onto it; on every other
  // path it is the server's peer address. All forwarded/proxy headers —
  // including cf-connecting-ip — are client-controlled outside the Worker and
  // are deliberately ignored so they cannot mint unlimited rate-limit buckets.
  const socketIp = validIpLiteral(req && req.socket && req.socket.remoteAddress);
  return socketIp || 'unknown';
}

// ─── SERVER-SIDE RATE LIMITING (per warm instance) ──────────────────────────

// Bounded so a burst of unique keys (for example spoofed proxy IP headers that
// reach a function directly) cannot grow the map without limit in a warm
// instance. Entries are swept on a timer and, under pressure, evicted oldest
// first. This limiter is a best-effort guard only; durable limits use Upstash.
const rateBuckets = new Map();
const RATE_BUCKET_MAX = 10000;
let rateSweepAt = 0;
let lastRateWarnAt = 0;

function warnRateLimitOnce(message) {
  const now = Date.now();
  if (now - lastRateWarnAt < 60 * 1000) return;
  lastRateWarnAt = now;
  console.warn(message);
}

function sweepRateBuckets(now) {
  for (const [k, b] of rateBuckets) {
    if (b.resetAt < now) rateBuckets.delete(k);
  }
  while (rateBuckets.size >= RATE_BUCKET_MAX) {
    const oldest = rateBuckets.keys().next();
    if (oldest.done) break;
    rateBuckets.delete(oldest.value);
  }
}

function rateLimit(key, maxAttempts, windowMs) {
  const now = Date.now();
  if (now > rateSweepAt || rateBuckets.size >= RATE_BUCKET_MAX) {
    rateSweepAt = now + 5 * 60 * 1000;
    sweepRateBuckets(now);
  }
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  const allowed = bucket.count <= maxAttempts;
  return {
    allowed,
    remaining: Math.max(0, maxAttempts - bucket.count),
    resetIn: Math.ceil((bucket.resetAt - now) / 1000),
  };
}

function resetRateLimit(key) {
  rateBuckets.delete(key);
}

// ─── SHARED RATE LIMITING (Upstash Redis, Supabase RPC, local fallback) ─────
// The in-memory buckets above only cover one warm serverless instance, so a
// determined attacker can multiply attempts by hitting fresh instances. When
// configured, Upstash is primary; the server-only Supabase RPC is the shared
// fallback. If neither shared provider is available, the bounded local guard
// keeps requests available while emitting a health warning.
function upstashConfig() {
  const url = env('UPSTASH_REDIS_REST_URL');
  const token = env('UPSTASH_REDIS_REST_TOKEN');
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

const REDIS_TIMEOUT_MS = 1500;

async function redisPipeline(cmds) {
  const cfg = upstashConfig();
  if (!cfg) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);
  try {
    const resp = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(cmds),
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`Upstash HTTP ${resp.status}`);
    const out = await resp.json();
    if (!Array.isArray(out)) throw new Error('Upstash bad response');
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// A failed command is returned per-command by the Upstash pipeline, so a
// silent `null` would look like "no counter" and fail open. Treat it as an
// outage and use the shared database fallback.
function redisValue(row) {
  if (row && Object.prototype.hasOwnProperty.call(row, 'error')) {
    throw new Error('Upstash command failed');
  }
  return row && Object.prototype.hasOwnProperty.call(row, 'result') ? row.result : null;
}

function redisKey(key) {
  return `zashm:rl:${String(key).slice(0, 200)}`;
}

async function databaseRateLimit(key, maxAttempts, windowSec, action) {
  const hashedKey = crypto.createHash('sha256').update(String(key)).digest('hex');
  const { data, error } = await supabaseAdmin().rpc('zshm_rate_limit', {
    p_key: hashedKey,
    p_max_attempts: maxAttempts,
    p_window_seconds: windowSec,
    p_action: action,
  });
  if (error) throw error;
  const result = Array.isArray(data) ? data[0] : data;
  if (!result || typeof result !== 'object') throw new Error('Database rate limiter returned an invalid response');
  return result;
}

function formatDatabaseRateLimit(result) {
  const count = Number(result && result.count);
  const resetIn = Number(result && result.resetIn);
  if (!Number.isFinite(count) || !Number.isFinite(resetIn) ||
      typeof result.allowed !== 'boolean') {
    throw new Error('Database rate limiter returned invalid counters');
  }
  return {
    allowed: result.allowed,
    remaining: Math.max(0, Number(result.remaining) || 0),
    resetIn,
  };
}

/**
 * Async, durable counterpart of rateLimit(). Always resolves to the same
 * { allowed, remaining, resetIn } shape. Use this in HTTP handlers; rateLimit()
 * stays synchronous for tests and as the fallback.
 *
 * Counters are shared when Upstash is configured or the Supabase RPC migration
 * is applied. Without either provider, the bounded fallback is per-instance.
 * Mutations pass `{ strict: true }` (see rateLimitSharedStrict) so a total
 * provider outage fails closed instead of silently downgrading to one instance.
 * See docs/security-production-checklist.md for rollout requirements.
 */
async function rateLimitShared(key, maxAttempts, windowMs, options) {
  const strict = !!(options && options.strict === true);
  const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
  const unavailable = () => {
    warnRateLimitOnce(strict
      ? 'Shared rate limit unavailable, failing closed for a protected mutation'
      : 'Shared rate limit unavailable, using per-instance fallback');
    if (strict) {
      return {
        allowed: false,
        degraded: true,
        remaining: 0,
        resetIn: Math.max(1, Math.ceil(windowMs / 1000)),
      };
    }
    return rateLimit(key, maxAttempts, windowMs);
  };
  if (!upstashConfig()) {
    try {
      const result = await databaseRateLimit(key, maxAttempts, windowSec, 'consume');
      return formatDatabaseRateLimit(result);
    } catch (e) {
      return unavailable();
    }
  }

  try {
    const rk = redisKey(key);
    const out = await redisPipeline([
      ['INCR', rk],
      ['EXPIRE', rk, String(windowSec), 'NX'],
      ['TTL', rk],
    ]);
    const count = Number(redisValue(out && out[0]));
    if (!Number.isFinite(count)) throw new Error('Upstash INCR failed');
    const rawTtl = Number(redisValue(out && out[2]));
    const resetIn = Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : windowSec;
    if (rawTtl === -1) {
      // A counter without an expiry would never reset. Repair it; if the
      // repair fails the fallback below still applies.
      try {
        await redisPipeline([['EXPIRE', rk, String(windowSec)]]);
      } catch (e) {
        /* best effort */
      }
    }
    return {
      allowed: count <= maxAttempts,
      remaining: Math.max(0, maxAttempts - count),
      resetIn,
    };
  } catch (e) {
    try {
      return formatDatabaseRateLimit(
        await databaseRateLimit(key, maxAttempts, windowSec, 'consume')
      );
    } catch (databaseError) {
      // Neither shared provider is available. Read-only routes keep the bounded
      // per-instance guard; protected mutations fail closed instead.
      return unavailable();
    }
  }
}

/**
 * Strict variant for state-changing/limited routes. When BOTH Upstash and the
 * shared database RPC are unavailable it returns { allowed: false, degraded:
 * true, resetIn } instead of downgrading to the per-instance memory bucket.
 * Read-only endpoints keep the lenient rateLimitShared so a provider outage
 * cannot take the catalogue or dashboard offline.
 */
async function rateLimitSharedStrict(key, maxAttempts, windowMs) {
  return rateLimitShared(key, maxAttempts, windowMs, { strict: true });
}

/** Read a durable counter without incrementing it (used by the coupon lockout). */
async function rateLimitPeekShared(key) {
  if (!upstashConfig()) {
    try {
      const result = await databaseRateLimit(key, 1, 60, 'peek');
      const count = Number(result.count);
      const resetIn = Number(result.resetIn);
      if (!Number.isFinite(count) || !Number.isFinite(resetIn)) {
        throw new Error('Database rate limiter returned invalid counters');
      }
      return { count, resetIn };
    } catch (e) {
      warnRateLimitOnce('Shared rate limit unavailable, using per-instance fallback');
    }
    const b = rateBuckets.get(key);
    if (!b || b.resetAt < Date.now()) return { count: 0, resetIn: 0 };
    return { count: b.count, resetIn: Math.ceil((b.resetAt - Date.now()) / 1000) };
  }
  try {
    const rk = redisKey(key);
    const out = await redisPipeline([['GET', rk], ['TTL', rk]]);
    const count = Number(redisValue(out && out[0])) || 0;
    const ttl = Number(redisValue(out && out[1]));
    return { count, resetIn: Number.isFinite(ttl) && ttl > 0 ? ttl : 0 };
  } catch (e) {
    try {
      const result = await databaseRateLimit(key, 1, 60, 'peek');
      const count = Number(result.count);
      const resetIn = Number(result.resetIn);
      if (!Number.isFinite(count) || !Number.isFinite(resetIn)) {
        throw new Error('Database rate limiter returned invalid counters');
      }
      return { count, resetIn };
    } catch (databaseError) {
      warnRateLimitOnce('Shared rate limit unavailable, using per-instance fallback');
      const b = rateBuckets.get(key);
      if (!b || b.resetAt < Date.now()) return { count: 0, resetIn: 0 };
      return { count: b.count, resetIn: Math.ceil((b.resetAt - Date.now()) / 1000) };
    }
  }
}

/** Clear a counter in both stores (best effort). */
async function resetRateLimitShared(key) {
  rateBuckets.delete(key);
  let cleared = false;
  if (upstashConfig()) {
    try {
      const out = await redisPipeline([['DEL', redisKey(key)]]);
      redisValue(out && out[0]);
      cleared = true;
    } catch (e) { /* try the database fallback */ }
  }
  try {
    await databaseRateLimit(key, 1, 60, 'reset');
    cleared = true;
  } catch (e) { /* local counter was already cleared */ }
  if (!cleared) warnRateLimitOnce('Shared rate limit reset unavailable; local counter was cleared');
}

function tooMany(res, resetIn, extra) {
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(resetIn || 60))));
  return json(res, 429, Object.assign({
    error: `Too many attempts. Try again in ${Math.ceil((resetIn || 60) / 60)} minute(s).`,
    rateLimited: true,
  }, extra || {}));
}

// ─── SESSION TOKENS (HMAC signed, stateless) ────────────────────────────────
// SESSION_TTL_MS is defined with the cookie helpers above (4 hours).

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(s, 'base64');
}

function hmac(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest();
}

function signSession(user) {
  const secret = requireSecret('SESSION_SECRET');
  const now = Date.now();
  const sv = Number(
    user.session_version != null
      ? user.session_version
      : (user.sessionVersion != null ? user.sessionVersion : 0)
  ) || 0;
  const payload = {
    sub: String(user.id),
    role: String(user.role || ''),
    name: String(user.name || ''),
    email: String(user.email || ''),
    sv,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const encoded = b64url(JSON.stringify(payload));
  const sig = hmac(encoded, secret).toString('hex');
  return `${encoded}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) return null;
  try {
    const secret = requireSecret('SESSION_SECRET');
    const idx = token.lastIndexOf('.');
    const encoded = token.slice(0, idx);
    const sig = token.slice(idx + 1);
    const expected = hmac(encoded, secret).toString('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(fromB64url(encoded).toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    if (!payload.sub) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function readBearer(req) {
  const h = req.headers.authorization || '';
  if (!h.toLowerCase().startsWith('bearer ')) return null;
  return verifySession(h.slice(7).trim());
}

/**
 * Resolve the session from the HttpOnly cookie first, then from a legacy
 * Authorization: Bearer token. Returns { session, source } or null.
 * `source` is used by requirePerm to decide whether CSRF/Origin checks apply:
 * a cookie is attached automatically by the browser, a Bearer token is not.
 */
function readSession(req) {
  const cookies = parseCookies(req);
  const cookieToken = cookies[SESSION_COOKIE];
  if (cookieToken) {
    const session = verifySession(cookieToken);
    if (session) return { session, source: 'cookie' };
  }
  const session = readBearer(req);
  if (session) return { session, source: 'bearer' };
  return null;
}

// ─── PERMISSIONS (server-side, authoritative) ───────────────────────────────

const PERMISSIONS = {
  admin: ['*'],
  manager: [
    'products.read', 'products.write',
    'orders.read', 'orders.write',
    'discounts.read', 'discounts.write',
    'reviews.read', 'reviews.write',
    'analytics.read', 'dashboard.read',
  ],
  support: ['orders.read', 'dashboard.read'],
};

function can(session, permission) {
  if (!session) return false;
  const perms = PERMISSIONS[session.role] || [];
  return perms.includes('*') || perms.includes(permission);
}

/** Returns the verified session or sends an error response and returns null.
 *
 * Re-reads the user row from the database on every privileged call so that a
 * role change, an account deletion, or (after applying
 * supabase/session_revocation.sql) a session-version bump takes effect
 * immediately instead of lingering for up to the 4h token TTL. The DB role is
 * authoritative — the role baked into the token is ignored. */
async function requirePerm(req, res, permission) {
  const auth = readSession(req);
  if (!auth) {
    json(res, 401, { error: 'Authentication required' });
    return null;
  }

  // Every state-changing privileged call must name an allowed Origin, including
  // Bearer calls: a non-browser client can always send one. Double-submit CSRF
  // remains cookie-only because a cross-site page cannot set a Bearer header.
  if (isUnsafeMethod(req)) {
    if (!requestOriginAllowed(req)) {
      json(res, 403, { error: 'Request origin is not allowed' });
      return null;
    }
    if (auth.source === 'cookie' && !csrfHeaderValid(req)) {
      json(res, 403, { error: 'CSRF validation failed' });
      return null;
    }
  }

  const token = auth.session;

  let row;
  try {
    const { data, error } = await supabaseAdmin()
      .from('users')
      .select('*')
      .eq('id', token.sub)
      .maybeSingle();
    if (error) throw error;
    row = data;
  } catch (e) {
    safeLogError('Session re-check failed', e);
    json(res, 401, { error: 'Session could not be verified. Please sign in again.' });
    return null;
  }

  if (!row) {
    json(res, 401, { error: 'Authentication required' });
    return null;
  }

  const tokenSv = Number(token.sv || 0);
  const dbSv = Number(
    row.session_version != null
      ? row.session_version
      : (row.sessionVersion != null ? row.sessionVersion : 0)
  ) || 0;
  if (tokenSv !== dbSv) {
    json(res, 401, { error: 'Session expired. Please sign in again.' });
    return null;
  }

  const session = { ...token, role: String(row.role || '') };
  if (!can(session, permission)) {
    json(res, 403, { error: 'Forbidden' });
    return null;
  }
  return session;
}

// ─── PASSWORD HASHING (scrypt, server-side only) ────────────────────────────

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function legacyClean(password) {
  // exact transformation used by the legacy client-side SHA-256 hashes
  return String(password).replace(/["'\\]/g, '').trim();
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (err, dk) =>
      err ? reject(err) : resolve(dk)
    );
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function legacySha256(password) {
  return crypto.createHash('sha256').update(legacyClean(password) + 'zashm_salt_2024', 'utf8').digest('hex');
}

function safeEqualHex(aHex, bHex) {
  try {
    const a = Buffer.from(String(aHex), 'utf8');
    const b = Buffer.from(String(bHex), 'utf8');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

/**
 * Verifies a password against the stored value.
 * Returns { valid, needsRehash }.
 *  - scrypt$...   -> current scheme
 *  - 64-hex       -> legacy SHA-256 + static salt (upgraded on next login)
 *  - anything else-> legacy plaintext row (verified once, then upgraded to scrypt;
 *                     no plaintext is ever stored, logged or returned from now on)
 */
async function verifyPassword(password, stored) {
  const value = String(stored || '');
  if (!value) return { valid: false, needsRehash: false };

  if (value.startsWith('scrypt$')) {
    const parts = value.split('$');
    if (parts.length !== 6) return { valid: false, needsRehash: false };
    const [, N, r, p, saltHex, hashHex] = parts;
    try {
      const derived = await new Promise((resolve, reject) => {
        crypto.scrypt(
          String(password),
          Buffer.from(saltHex, 'hex'),
          parseInt(hashHex.length / 2, 10) || SCRYPT.keylen,
          { N: parseInt(N, 10), r: parseInt(r, 10), p: parseInt(p, 10) },
          (err, dk) => (err ? reject(err) : resolve(dk))
        );
      });
      return { valid: safeEqualHex(derived.toString('hex'), hashHex), needsRehash: false };
    } catch (e) {
      return { valid: false, needsRehash: false };
    }
  }

  if (/^[a-f0-9]{64}$/i.test(value)) {
    return { valid: safeEqualHex(legacySha256(password), value.toLowerCase()), needsRehash: true };
  }

  const clean = legacyClean(password);
  const valid = safeEqualHex(
    crypto.createHash('sha256').update(clean, 'utf8').digest('hex'),
    crypto.createHash('sha256').update(value, 'utf8').digest('hex')
  );
  return { valid, needsRehash: true };
}

// ─── ATOMIC SESSION REVOCATION ──────────────────────────────────────────────
// A read-then-write of session_version can lose a concurrent revocation. Every
// bump therefore carries the value it read in the UPDATE predicate and retries
// on a conflict, so two simultaneous callers cannot both write the same +1.
function sessionVersionColumn(row) {
  if (!row) return null;
  if (Object.prototype.hasOwnProperty.call(row, 'session_version')) return 'session_version';
  if (Object.prototype.hasOwnProperty.call(row, 'sessionVersion')) return 'sessionVersion';
  return null;
}

async function bumpSessionVersion(sb, userId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: row, error } = await sb.from('users').select('*').eq('id', userId).maybeSingle();
    if (error) throw error;
    if (!row) return false;
    const column = sessionVersionColumn(row);
    if (!column) return false;
    const current = Number(row[column]) || 0;
    const { data: updated, error: updateError } = await sb
      .from('users')
      .update({ [column]: current + 1 })
      .eq('id', userId)
      .eq(column, current)
      .select(column);
    if (updateError) throw updateError;
    if (Array.isArray(updated) && updated.length) return true;
  }
  return false;
}

async function updateUserRow(sb, id, write, { invalidateSessions = false } = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: row, error } = await sb.from('users').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!row) return { ok: false, reason: 'missing' };
    const column = sessionVersionColumn(row);
    const current = column ? (Number(row[column]) || 0) : 0;
    const update = { ...write };
    if (invalidateSessions && column) update[column] = current + 1;
    let query = sb.from('users').update(update).eq('id', id);
    if (invalidateSessions && column) query = query.eq(column, current);
    const { data: updated, error: updateError } = await query.select('id');
    if (updateError) throw updateError;
    if (Array.isArray(updated) && updated.length) {
      return { ok: true, versioned: Boolean(invalidateSessions && column) };
    }
  }
  return { ok: false, reason: 'conflict' };
}

// ─── TRACKING TOKENS (stateless, no schema change) ──────────────────────────
//
// Legacy links are 32 hex chars: HMAC(`track:<id>`) truncated. They carry no
// embedded expiry, so their lifetime is bounded from the ORDER's date/timestamp
// (trackingTtlMs, 720h by default) when the caller supplies it. New links use
// `v1.<expiry-ms>.<hmac>` and are unchanged. TRACKING_TOKEN_TTL_HOURS can set a
// different positive duration for both shapes; rotating SESSION_SECRET still
// invalidates every link.
function legacyTrackToken(orderId) {
  const secret = requireSecret('SESSION_SECRET');
  return hmac(`track:${orderId}`, secret).toString('hex').slice(0, 32);
}

function expiringTrackToken(orderId, expiresAt) {
  const secret = requireSecret('SESSION_SECRET');
  return hmac(`track:${orderId}:${expiresAt}`, secret).toString('hex').slice(0, 32);
}

function trackingTtlMs() {
  const raw = env('TRACKING_TOKEN_TTL_HOURS');
  const configuredHours = raw ? Number(raw) : 720;
  const hours = Number.isFinite(configuredHours) && configuredHours > 0
    ? configuredHours
    : 720;
  // Cap at ten years so a typo cannot create effectively-permanent tokens.
  return Math.min(Math.floor(hours * 60 * 60 * 1000), 10 * 365 * 24 * 60 * 60 * 1000);
}

function trackToken(orderId, expiresAt) {
  const explicit = Number(expiresAt);
  const ttl = trackingTtlMs();
  const exp = Number.isFinite(explicit) && explicit > 0
    ? Math.floor(explicit)
    : (ttl ? Date.now() + ttl : 0);
  if (!exp) return legacyTrackToken(orderId);
  return `v1.${exp}.${expiringTrackToken(orderId, exp)}`;
}

/** Issue time used to bound legacy tracking links. Accepts an ISO timestamp,
 * epoch milliseconds, an order row (`timestamps.created` preferred, `date`
 * fallback) and malformed legacy values (→ null = fail closed). Future clocks
 * are clamped to now so they cannot extend a link's lifetime. */
function trackingOrderIssuedAt(value) {
  if (value === undefined || value === null) return null;
  const fromText = (raw) => {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw > 0 ? Math.min(raw, Date.now()) : null;
    }
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const ms = Date.parse(raw.trim());
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, Date.now()) : null;
  };
  if (typeof value !== 'object') return fromText(value);

  const rawTimestamps = parseJsonField(value.timestamps, {});
  const timestamps = rawTimestamps && typeof rawTimestamps === 'object' && !Array.isArray(rawTimestamps)
    ? rawTimestamps
    : {};
  for (const field of ['created', 'pending', 'Pending']) {
    if (timestamps[field] === undefined || timestamps[field] === null || timestamps[field] === '') continue;
    const ms = fromText(timestamps[field]);
    if (ms !== null) return ms;
  }
  if (typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date.trim())) {
    return fromText(`${value.date.trim()}T00:00:00Z`);
  }
  return null;
}

function verifyTrackToken(orderId, token, orderDate) {
  if (!orderId || !token || typeof token !== 'string') return false;
  const versioned = token.match(/^v1\.(\d{1,16})\.([a-f0-9]{32})$/i);
  if (versioned) {
    const exp = Number(versioned[1]);
    if (!Number.isSafeInteger(exp) || exp <= Date.now()) return false;
    return safeEqualHex(expiringTrackToken(orderId, exp), versioned[2].toLowerCase());
  }
  // Legacy: check the signature FIRST so an invalid token never triggers a DB
  // read (order ids stay unprobeable). With the order's date/timestamp supplied,
  // bound its age to the same TTL used for v1 links. Without it (internal
  // callers that have no row) the signature-only check is unchanged.
  if (!safeEqualHex(legacyTrackToken(orderId), token)) return false;
  if (orderDate !== undefined && orderDate !== null) {
    const issuedAt = trackingOrderIssuedAt(orderDate);
    if (issuedAt === null || issuedAt + trackingTtlMs() <= Date.now()) return false;
  }
  return true;
}

function trackingUrlFor(orderId) {
  return `${PUBLIC_BASE_URL()}/?track=${encodeURIComponent(orderId)}&tk=${trackToken(orderId)}`;
}

// ─── VALIDATION HELPERS ─────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EGYPT_PHONE_RE = /^01[0125][0-9]{8}$/;
const COUPON_CODE_RE = /^[A-Za-z0-9_-]{3,30}$/;

const EGYPT_GOVERNORATES = [
  'Cairo', 'Giza', 'Alexandria', 'Dakahlia', 'Sharqia', 'Qalyubia', 'Monufia',
  'Beheira', 'Kafr El Sheikh', 'Gharbia', 'Fayoum', 'Beni Suef', 'Minya',
  'Assiut', 'Sohag', 'Qena', 'Luxor', 'Aswan', 'Red Sea', 'North Sinai',
  'South Sinai', 'Ismailia', 'Suez', 'Port Said', 'Damietta', 'Matrouh',
  'New Valley',
];

// NOTE: must stay in sync with src/lib/egyptCities.js (kept as separate copies
// because CRA cannot import files outside src/ and api/ cannot import ESM).
const REMOTE_CITIES = [
  'Assiut', 'Sohag', 'Qena', 'Luxor', 'Aswan', 'Red Sea', 'North Sinai',
  'South Sinai', 'Matrouh', 'New Valley',
];

// Free-shipping threshold (EGP). Any order whose items subtotal reaches this
// amount ships free, regardless of governorate.
// MUST stay in sync with FREE_SHIPPING_THRESHOLD in src/lib/egyptCities.js.
const FREE_SHIPPING_THRESHOLD = 2500;

// The order is prepared only after an advance payment. When shipping is
// charged, that advance is the shipping fee; once shipping is free
// (subtotal >= 2,500) it becomes a confirmation deposit deducted from the
// total. Deposit tiers (owner policy): 2,500-4,000 EGP => 200 EGP; above 4,000 EGP => 300 EGP.
const CONFIRMATION_DEPOSIT = 200;
const CONFIRMATION_DEPOSIT_HIGH = 300;

// Cash-in line shown to the customer for the advance payment (Vodafone Cash or
// InstaPay). Same line as the support WhatsApp, so the receipt lands in the
// same conversation the team already answers.
const ADVANCE_PAYMENT_NUMBER = '01013380313';

function getShippingCost(city, subtotal) {
  if (!city) return 0;
  if (Number(subtotal) >= FREE_SHIPPING_THRESHOLD) return 0;
  return REMOTE_CITIES.includes(city) ? 100 : 65;
}

/**
 * The shipping fee an order actually carries.
 *
 * Stored totals are authoritative: `total = subtotal + shipping - discount`,
 * and `orders` has no shipping column, so the fee has to be read back from the
 * totals. Deriving it matters for orders created before free shipping shipped
 * (2026-12-01): their stored total still includes 65 / 100, and calling those
 * "free" while asking for a 100 EGP deposit would contradict the tracking page.
 * An explicit `shippingCost` wins; only an order without usable totals falls
 * back to the city table.
 */
function resolveShippingCost(order = {}) {
  const city = str(order.city).trim();
  const subtotal = Number(order.subtotal);
  const total = Number(order.total);
  const discount = Number(order.discount) || 0;
  if (order.shippingCost != null && Number.isFinite(Number(order.shippingCost))) {
    return Math.max(0, Number(order.shippingCost));
  }
  if (Number.isFinite(total) && total > 0 && Number.isFinite(subtotal) && subtotal >= 0) {
    return Math.max(0, Math.round(total - subtotal + discount));
  }
  return getShippingCost(city, Number.isFinite(subtotal) ? subtotal : 0);
}

/**
 * Split an order into what the customer pays before we prepare it and what is
 * left for cash on delivery. The advance is never added on top of the total:
 * it is part of it, so `dueNow + dueOnDelivery === total`.
 *
 * A missing city or a zero total cannot promise an advance payment; in that
 * case both figures stay zero and the message omits the payment block.
 * MUST stay in sync with advancePaymentSplit() in src/lib/payment.mjs.
 */
function advancePaymentSplit(order = {}) {
  const city = str(order.city).trim();
  const subtotal = Number(order.subtotal);
  const total = Number(order.total);
  const orderTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const shipping = resolveShippingCost(order);
  const freeShipping = Boolean(city) && Number.isFinite(subtotal) && subtotal >= FREE_SHIPPING_THRESHOLD;

  let kind = 'none';
  let dueNow = 0;
  // A city is required before any money is requested: without an address the
  // order cannot be verified or shipped, so the customer is never asked to pay.
  if (orderTotal > 0 && Boolean(city) && shipping > 0) {
    kind = 'shipping';
    dueNow = shipping;
  } else if (orderTotal > 0 && freeShipping) {
    kind = 'deposit';
    dueNow = Number(subtotal) > 4000 ? CONFIRMATION_DEPOSIT_HIGH : CONFIRMATION_DEPOSIT;
  }

  // Keep the invariant exact for a fractional total: the UI prints the stored
  // total as-is, so rounding here would leave a <1 EGP visible mismatch.
  dueNow = Math.max(0, Math.min(Math.round(dueNow), orderTotal));
  return {
    kind,
    dueNow,
    dueOnDelivery: Math.max(0, orderTotal - dueNow),
    shipping,
    freeShipping,
    total: orderTotal,
  };
}

function str(v) {
  return typeof v === 'string' ? v : '';
}

function cleanText(v, min, max) {
  const s = str(v).replace(/[<>]/g, '').trim();
  if (s.length < min || s.length > max) return null;
  return s;
}

function intInRange(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

const ADMIN_LIST_MAX_PAGE_SIZE = 200;

// Optional paging for admin list endpoints. With no `page`/`pageSize` query
// params the caller keeps the legacy "return every row" contract, which the
// dashboard, analytics, notifications and CSV export still depend on.
// Invalid values are clamped to safe defaults instead of rejecting the request,
// matching the existing `limit` handling in api/admin/reviews.js.
function parseListPagination(query, fallbackPageSize) {
  const q = query || {};
  if (q.page === undefined && q.pageSize === undefined) return null;
  const fallback = intInRange(fallbackPageSize, 1, ADMIN_LIST_MAX_PAGE_SIZE);
  const size = fallback === null ? 50 : fallback;
  const rawPage = intInRange(q.page === undefined ? 1 : q.page, 1, 100000);
  const rawSize = intInRange(q.pageSize === undefined ? size : q.pageSize, 1, ADMIN_LIST_MAX_PAGE_SIZE);
  return {
    page: rawPage === null ? 1 : rawPage,
    pageSize: rawSize === null ? size : rawSize,
  };
}

function paginationMeta(page, pageSize, count) {
  const total = Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  return {
    page: safePage,
    pageSize,
    total,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}

function numInRange(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function isHttpsUrl(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

// Convert Arabic-Indic (٠-٩) and Eastern Arabic (۰-۹) digits to ASCII.
function normalizeDigits(v) {
  return String(v)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

// Normalize an Egyptian mobile number: Arabic digits → ASCII, strip common
// separators, and accept +20 / 0020 / 20 country-code forms.
function normalizePhone(v) {
  let s = normalizeDigits(v).trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('00')) s = s.slice(2);
  if (s.startsWith('20') && s.length === 12 && s.charAt(2) === '1') s = '0' + s.slice(2);
  else if (s.length === 10 && s.charAt(0) === '1') s = '0' + s;
  return s;
}

// Current calendar date (YYYY-MM-DD) in Egypt time. The storefront applies and
// validates coupons using the visitor's local (Cairo) date, so the server must
// use the same timezone for expiry windows — otherwise a coupon that starts
// "today" is wrongly rejected for the first hours of the Cairo day (UTC lags).
function cairoDateString(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date || new Date());
  let year = '';
  let month = '';
  let day = '';
  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
  }
  return `${year}-${month}-${day}`;
}

function validateOrderPayload(body) {
  const errors = [];
  const items = body && Array.isArray(body.items) ? body.items : null;
  if (!items || items.length < 1 || items.length > 30) {
    return { ok: false, errors: ['Your bag is empty or contains too many items.'] };
  }

  const cleanItems = [];
  for (const raw of items) {
    const productId = intInRange(raw && raw.productId, 1, Number.MAX_SAFE_INTEGER);
    if (productId === null) { errors.push('Invalid product id.'); break; }
    const qty = intInRange(raw && raw.qty, 1, 20);
    if (qty === null) { errors.push('Invalid quantity for an item.'); break; }
    const size = str(raw.size).slice(0, 50);
    const color = str(raw.color).slice(0, 50);
    cleanItems.push({ productId, qty, size, color });
  }
  if (errors.length) return { ok: false, errors };

  const c = (body && body.customer) || {};
  const name = cleanText(c.name, 2, 100);
  const address = cleanText(c.address, 5, 300);
  const phone = normalizePhone(c.phone);
  const city = str(c.city).trim();

  if (name === null) errors.push('Please enter your full name (at least 2 characters).');
  if (!EGYPT_PHONE_RE.test(phone)) errors.push('Please enter a valid Egyptian mobile number (e.g. 01XXXXXXXXX).');
  const phoneAlt = c.phoneAlt ? normalizePhone(c.phoneAlt) : '';
  if (phoneAlt && (!EGYPT_PHONE_RE.test(phoneAlt) || phoneAlt === phone)) {
    errors.push('The alternative phone number is invalid or the same as the primary one.');
  }
  const email = str(c.email).trim();
  if (email && (email.length > 200 || !EMAIL_RE.test(email))) errors.push('Please enter a valid email address.');
  if (address === null) errors.push('Please enter a complete street address (at least 5 characters).');
  if (!EGYPT_GOVERNORATES.includes(city)) errors.push('Please select your governorate from the list.');

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    items: cleanItems,
    customer: { name, phone, phoneAlt, email, address, city, notes: str(c.notes).slice(0, 500) },
  };
}

/**
 * Validate an admin order edit. The customer block is always required (the
 * dashboard sends the complete current values), while `items` and `couponCode`
 * are optional: omitting them means "keep the stored value". Item validation
 * mirrors validateOrderPayload so an edited cart obeys exactly the same bounds
 * as a newly placed one.
 */
function validateOrderEditPayload(body) {
  const errors = [];
  const c = (body && body.customer) || {};
  const name = cleanText(c.name, 2, 100);
  const address = cleanText(c.address, 5, 300);
  const phone = normalizePhone(c.phone);
  const city = str(c.city).trim();

  if (name === null) errors.push('Please enter the customer full name (at least 2 characters).');
  if (!EGYPT_PHONE_RE.test(phone)) errors.push('Please enter a valid Egyptian mobile number (e.g. 01XXXXXXXXX).');
  const phoneAlt = c.phoneAlt ? normalizePhone(c.phoneAlt) : '';
  if (phoneAlt && (!EGYPT_PHONE_RE.test(phoneAlt) || phoneAlt === phone)) {
    errors.push('The alternative phone number is invalid or the same as the primary one.');
  }
  const email = str(c.email).trim();
  if (email && (email.length > 200 || !EMAIL_RE.test(email))) errors.push('Please enter a valid email address.');
  if (address === null) errors.push('Please enter a complete street address (at least 5 characters).');
  if (!EGYPT_GOVERNORATES.includes(city)) errors.push('Please select the governorate from the list.');

  let items = null;
  if (body && body.items !== undefined) {
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) {
      errors.push('The order must contain between 1 and 30 items.');
    } else {
      items = [];
      for (const raw of body.items) {
        const productId = intInRange(raw && raw.productId, 1, Number.MAX_SAFE_INTEGER);
        const qty = intInRange(raw && raw.qty, 1, 20);
        if (productId === null || qty === null) {
          errors.push('Invalid item or quantity in the edited order.');
          items = null;
          break;
        }
        items.push({
          productId,
          qty,
          size: str(raw.size).slice(0, 50),
          color: str(raw.color).slice(0, 50),
        });
      }
    }
  }

  let couponProvided = false;
  let couponCode = null;
  if (body && Object.prototype.hasOwnProperty.call(body, 'couponCode')) {
    couponProvided = true;
    couponCode = str(body.couponCode).trim().toUpperCase();
    if (couponCode && !COUPON_CODE_RE.test(couponCode)) {
      errors.push('A valid discount code is required.');
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    customer: {
      name,
      phone,
      phoneAlt,
      email,
      address,
      city,
      notes: str(c.notes).slice(0, 500),
    },
    items,
    couponProvided,
    couponCode,
  };
}

// Product gallery budget. Mirrors the admin ImageUploader default; direct API
// and CSV writes are clamped to the same number of images.
const MAX_PRODUCT_IMAGES = 10;

// ─── PER-SIZE BODY WINDOWS (size finder) ────────────────────────────────────
// The owner can publish, per product and per size, the height/weight window a
// size is meant for. Shape: { "M": { minWeight, maxWeight, minHeight, maxHeight } }.
// This mirrors sanitizeSizeRanges() in src/lib/fit.js; keep the two in step.
// Junk is dropped rather than stored, inverted pairs are swapped, and a size
// with no usable bound is removed entirely.
const SIZE_RANGE_BOUNDS = {
  minWeight: [30, 250],
  maxWeight: [30, 250],
  minHeight: [120, 230],
  maxHeight: [120, 230],
};

function sizeRangeBound(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const [min, max] = SIZE_RANGE_BOUNDS[field];
  if (n < min || n > max) return null;
  return Math.round(n);
}

function sanitizeSizeRangesInput(value, sizes) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const declared = new Map();
  for (const size of Array.isArray(sizes) ? sizes : []) {
    const label = str(size).trim();
    if (label) declared.set(label.toLowerCase(), label);
  }
  const out = {};
  for (const [rawKey, rawRange] of Object.entries(value)) {
    if (!rawRange || typeof rawRange !== 'object' || Array.isArray(rawRange)) continue;
    const trimmed = str(rawKey).trim();
    if (!trimmed) continue;
    const key = declared.get(trimmed.toLowerCase()) || trimmed;

    let minWeight = sizeRangeBound(rawRange.minWeight, 'minWeight');
    let maxWeight = sizeRangeBound(rawRange.maxWeight, 'maxWeight');
    let minHeight = sizeRangeBound(rawRange.minHeight, 'minHeight');
    let maxHeight = sizeRangeBound(rawRange.maxHeight, 'maxHeight');

    if (minWeight !== null && maxWeight !== null && minWeight > maxWeight) {
      [minWeight, maxWeight] = [maxWeight, minWeight];
    }
    if (minHeight !== null && maxHeight !== null && minHeight > maxHeight) {
      [minHeight, maxHeight] = [maxHeight, minHeight];
    }

    if (minWeight === null && maxWeight === null && minHeight === null && maxHeight === null) continue;
    out[key] = { minWeight, maxWeight, minHeight, maxHeight };
  }
  return out;
}

function validateProductPayload(p) {
  const errors = [];
  const name = cleanText(p.name, 1, 200);
  const category = cleanText(p.category, 1, 60);
  const price = numInRange(p.price, 1, 10000000);
  const stock = intInRange(p.stock, 0, 1000000);

  if (name === null) errors.push('Product name is required');
  if (category === null) errors.push('Category is required');
  if (price === null) errors.push('A valid price is required');
  if (stock === null) errors.push('A valid stock is required');

  let salePrice = null;
  if (p.salePrice !== null && p.salePrice !== undefined && p.salePrice !== '') {
    salePrice = numInRange(p.salePrice, 0, 10000000);
    if (salePrice === null) errors.push('Invalid sale price');
    // Same rule as the storefront: 0 means "no discount", never a free order.
    else if (!(salePrice > 0)) salePrice = null;
  }

  // Option labels are compared the same way the admin UI does (trim, collapse
  // whitespace, ignore case) and repeats are dropped while keeping the first
  // spelling — a duplicate size/colour must never be stored twice and must
  // never double-count stock. Variant keys are built from these spellings.
  const strArr = (v, maxLen, maxItems) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set();
    const unique = [];
    for (const raw of v.slice(0, maxItems)) {
      const value = str(raw).replace(/[<>]/g, '').trim().slice(0, maxLen);
      if (!value) continue;
      const key = value.replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(value);
    }
    return unique;
  };

  const sizes = strArr(p.sizes, 40, 30);
  const colors = strArr(p.colors, 40, 30);

  const images = Array.isArray(p.images)
    ? p.images.slice(0, MAX_PRODUCT_IMAGES).map((u) => str(u).slice(0, 2000)).filter((u) => u && isHttpsUrl(u))
    : [];

  let variantStock = {};
  if (p.variantStock && typeof p.variantStock === 'object' && !Array.isArray(p.variantStock)) {
    const keys = Object.keys(p.variantStock).slice(0, 200);
    for (const k of keys) {
      const val = intInRange(p.variantStock[k], 0, 1000000);
      if (val === null) { errors.push('Invalid variant stock'); break; }
      variantStock[str(k).slice(0, 100)] = val;
    }
  }

  // products.stock is server-authoritative for variant products: recompute it
  // from the DECLARED combinations only instead of trusting the client. Orphan
  // keys stay untouched inside variantStock but never contribute to the
  // sellable total. Legacy products (no declared size/colour lists) keep their
  // submitted global counter.
  let storedStock = stock;
  if (sizes.length > 0 && colors.length > 0) {
    storedStock = 0;
    for (const size of sizes) {
      for (const color of colors) {
        const qty = Number(variantStock[`${size}-${color}`]);
        if (Number.isFinite(qty) && qty > 0) storedStock += qty;
      }
    }
  }

  if (errors.length) return null;

  return {
    name,
    category,
    price,
    salePrice,
    stock: storedStock,
    sizes,
    colors,
    images,
    variantStock,
    sku: str(p.sku).replace(/[<>]/g, '').slice(0, 60),
    label: str(p.label).replace(/[<>]/g, '').slice(0, 40),
    description: str(p.description).replace(/[<>]/g, '').slice(0, 5000),
    sizeGuide: p.sizeGuide && isHttpsUrl(p.sizeGuide) ? str(p.sizeGuide).slice(0, 2000) : null,
    sizeRanges: sanitizeSizeRangesInput(p.sizeRanges, sizes),
    active: p.active === undefined ? true : Boolean(p.active),
  };
}

// ─── COUPON PRICING (single source of truth) ────────────────────────────────
// The coupons table grew two value columns over its lifetime: `value` (written
// by the console) and `discountValue` (legacy). Both are kept in sync by the
// admin API, but rows written before this fix may only have one of them. Every
// layer — admin validation, /api/coupons/validate, api/orders.js and the
// atomic_place_order() RPC — must resolve the SAME number, otherwise the price
// the customer sees can differ from the price that is charged. `value` wins
// when it is a usable number; `discountValue` is the fallback. Never call
// Number(row.value) directly.
function couponDiscountValue(row) {
  if (!row || typeof row !== 'object') return null;
  const candidates = [row.value, row.discountValue];
  for (const raw of candidates) {
    if (raw === null || raw === undefined || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

// Optional minimum cart subtotal (EGP). 0 / null / missing ⇒ no minimum.
function couponMinOrderAmount(row) {
  if (!row || typeof row !== 'object') return 0;
  const n = Number(row.minOrderAmount);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Optional absolute cap on the discount (EGP), mainly for percentage coupons.
// null / 0 / missing ⇒ no cap.
function couponMaxDiscount(row) {
  if (!row || typeof row !== 'object') return null;
  const n = Number(row.maxDiscount);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Compute the discount for a coupon row and an authoritative subtotal.
 * Returns { ok: true, discount, type, value } or { ok: false, reason }.
 * Mirrors supabase/atomic_place_order.sql exactly; keep them in sync.
 */
function computeCouponDiscount(coupon, subtotal) {
  const sub = Number(subtotal);
  if (!coupon || !Number.isFinite(sub) || sub <= 0) {
    return { ok: false, reason: 'invalid_subtotal' };
  }
  const min = couponMinOrderAmount(coupon);
  if (min > 0 && sub < min) return { ok: false, reason: 'min_order_amount' };

  const type = coupon.type === 'percentage' ? 'percentage' : 'fixed';
  const value = couponDiscountValue(coupon);
  if (value === null || value <= 0) return { ok: false, reason: 'invalid_value' };

  let discount = type === 'percentage'
    ? Math.round(sub * value / 100)
    : value;
  const cap = couponMaxDiscount(coupon);
  if (cap !== null) discount = Math.min(discount, cap);
  discount = Math.min(discount, sub); // never discount more than the cart
  discount = Math.max(0, Math.round(discount));
  if (discount <= 0) return { ok: false, reason: 'invalid_value' };
  return { ok: true, discount, type, value };
}

/**
 * True when the coupon is currently usable, ignoring the cart subtotal.
 * Kept in one place so /api/coupons/validate and api/orders.js can never
 * disagree about active / date window / usage limit. `today` is a Cairo
 * YYYY-MM-DD string.
 */
function couponIsRedeemable(row, today, { allowExhausted = false } = {}) {
  if (!row || typeof row !== 'object') return false;
  if (row.active !== true) return false;
  const start = str(row.startDate);
  const end = str(row.endDate);
  if (!start || !end || !(start <= today && end >= today)) return false;
  // When an existing order is edited and keeps its coupon, this order already
  // consumed a unit, so the exhausted usage limit must not reject it.
  if (!allowExhausted) {
    const used = Number(row.usageCount || 0);
    const limit = Number(row.usageLimit || 0);
    if (!Number.isFinite(used) || !Number.isFinite(limit) || !(used < limit)) return false;
    // Game rewards are single-use regardless of a legacy row's stored limit.
    if (typeof row.description === 'string' && row.description.startsWith('ZASHM_GAME:') && used >= 1) {
      return false;
    }
  }
  return couponDiscountValue(row) !== null;
}


// ─── BUNDLE OFFERS ───────────────────────────────────────────────────────────
// A bundle is a fixed-price offer for a set of products bought together.
// `items`: [{ productId, qty }] — product-level (variant does not matter).
// Pricing is server-authoritative: the client displays offers, but the order
// endpoint recomputes the discount from DB prices + active bundle rows.
function normalizeBundleItems(raw) {
  if (!Array.isArray(raw)) return null;
  const items = [];
  const seen = new Set();
  for (const entry of raw) {
    const productId = intInRange(entry && entry.productId, 1, Number.MAX_SAFE_INTEGER);
    const qty = intInRange(entry && entry.qty, 1, 20);
    if (productId === null || qty === null) return null;
    const key = String(productId);
    if (seen.has(key)) return null; // same product repeated — ambiguous
    seen.add(key);
    items.push({ productId, qty });
  }
  if (items.length < 2 || items.length > 10) return null;
  return items;
}

function bundleIsRedeemable(row, today) {
  if (!row || typeof row !== 'object') return false;
  if (row.active !== true) return false;
  const start = str(row.startDate || row.start_date);
  const end = str(row.endDate || row.end_date);
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) return false;
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  if (start && start > today) return false;
  if (end && end < today) return false;
  const price = Number(row.bundlePrice ?? row.bundle_price);
  if (!Number.isFinite(price) || price <= 0) return false;
  const items = normalizeBundleItems(row.items);
  return Array.isArray(items) && items.length >= 2;
}

function normalizeBundleRow(row) {
  if (!row || typeof row !== 'object') return null;
  const items = normalizeBundleItems(row.items);
  const bundlePrice = Number(row.bundlePrice ?? row.bundle_price);
  if (!items || !Number.isFinite(bundlePrice) || bundlePrice <= 0) return null;
  const id = row.id;
  return {
    id,
    name: cleanText(row.name, 2, 120) || `Bundle ${id ?? ''}`.trim(),
    items,
    bundlePrice: Math.round(bundlePrice * 100) / 100,
    active: row.active !== false,
    startDate: str(row.startDate || row.start_date) || null,
    endDate: str(row.endDate || row.end_date) || null,
  };
}

function validateBundlePayload(b) {
  const name = cleanText(b && b.name, 2, 120);
  const items = normalizeBundleItems(b && b.items);
  const bundlePrice = numInRange(b && (b.bundlePrice ?? b.bundle_price), 1, 10000000);
  const startDate = str(b && (b.startDate ?? b.start_date));
  const endDate = str(b && (b.endDate ?? b.end_date));
  if (!name || !items || bundlePrice === null) return null;
  if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
  if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return null;
  if (startDate && endDate && endDate < startDate) return null;
  if ((b && b.active !== undefined) && typeof b.active !== 'boolean') return null;
  return {
    name,
    items,
    bundlePrice: Math.round(bundlePrice * 100) / 100,
    active: b && b.active === undefined ? true : b.active,
    startDate: startDate || null,
    endDate: endDate || null,
  };
}

const money = (value) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Compute automatic fixed-price bundle savings for a cart.
 *
 * Bundles are applied to product-level units (size/color is deliberately
 * irrelevant), greedily by saving per complete set. A unit can only belong to
 * one bundle. Savings are returned both as a total and as per-line adjusted
 * prices so `api/orders.js` can fold them into the authoritative line totals;
 * this keeps the existing atomic_place_order() coupon check unchanged.
 *
 * @param {Array<{productId:number, qty:number, unitPrice:number}>} lines
 * @param {Array} bundles - active, date-valid bundle rows
 * @returns {{bundleDiscount:number, applications:Array, lineAdjustments:Map<number, object>}}
 */
function computeBundlePricing(lines, bundles) {
  const safeLines = Array.isArray(lines) ? lines.map((l, index) => ({
    index,
    productId: Number(l && l.productId),
    qty: Math.max(0, Math.floor(Number(l && l.qty) || 0)),
    unitPrice: Number(l && l.unitPrice),
  })) : [];
  const result = { bundleDiscount: 0, applications: [], lineAdjustments: new Map() };
  if (!safeLines.length || !Array.isArray(bundles) || !bundles.length) return result;

  // Each sellable unit gets its own slot. Order is line order, then unit order:
  // deterministic for both the browser preview and the server.
  const available = new Map();
  for (const line of safeLines) {
    if (!Number.isFinite(line.productId) || line.qty <= 0 ||
        !Number.isFinite(line.unitPrice) || line.unitPrice < 0) continue;
    const slots = available.get(line.productId) || [];
    for (let i = 0; i < line.qty; i += 1) {
      slots.push({ productId: line.productId, lineIndex: line.index, unitPrice: line.unitPrice });
    }
    available.set(line.productId, slots);
  }

  const candidates = [];
  for (const raw of bundles) {
    const bundle = normalizeBundleRow(raw);
    if (!bundle || bundle.active === false) continue;
    let sets = Infinity;
    for (const item of bundle.items) {
      const slots = available.get(item.productId) || [];
      sets = Math.min(sets, Math.floor(slots.length / item.qty));
    }
    if (!Number.isFinite(sets) || sets <= 0) continue;
    // A quick estimate is enough to order the candidates; the exact saving is
    // recomputed from the units actually consumed below.
    const estimate = bundle.items.reduce((sum, item) => {
      const slots = available.get(item.productId) || [];
      return sum + slots.slice(0, item.qty).reduce((s, u) => s + u.unitPrice, 0);
    }, 0);
    const savingPerSet = money(estimate - bundle.bundlePrice);
    if (savingPerSet <= 0) continue;
    candidates.push({ bundle, savingPerSet });
  }
  candidates.sort((a, b) => (b.savingPerSet - a.savingPerSet) ||
    (Number(a.bundle.id) - Number(b.bundle.id)) ||
    String(a.bundle.id).localeCompare(String(b.bundle.id)));

  const consumedByLine = new Map();

  for (const candidate of candidates) {
    const { bundle } = candidate;
    let sets = Infinity;
    for (const item of bundle.items) {
      const slots = available.get(item.productId) || [];
      sets = Math.min(sets, Math.floor(slots.length / item.qty));
    }
    if (!Number.isFinite(sets) || sets <= 0) continue;

    // Peek before consuming: an unprofitable bundle must leave every slot free
    // for the next candidate.
    const peek = [];
    for (const item of bundle.items) {
      const slots = available.get(item.productId) || [];
      peek.push(...slots.slice(0, item.qty * sets));
    }
    const normalTotal = peek.reduce((sum, u) => sum + u.unitPrice, 0);
    const bundleTotal = money(bundle.bundlePrice * sets);
    const saving = money(normalTotal - bundleTotal);
    if (saving <= 0) continue;

    // Commit: remove exactly the peeked units from their product pools.
    for (const item of bundle.items) {
      const slots = available.get(item.productId) || [];
      available.set(item.productId, slots.slice(item.qty * sets));
    }

    // Allocate in integer cents with largest-remainder rounding so the
    // adjusted unit prices always sum EXACTLY to the bundle price (and never
    // go negative from accumulated float rounding).
    const bundleCents = Math.round(bundleTotal * 100);
    const shares = peek.map((unit) => normalTotal > 0
      ? bundleCents * (unit.unitPrice / normalTotal)
      : bundleCents / peek.length);
    const cents = shares.map((share) => Math.floor(share));
    let leftover = bundleCents - cents.reduce((sum, value) => sum + value, 0);
    const byRemainder = shares
      .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
      .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
    for (let i = 0; i < leftover; i += 1) {
      cents[byRemainder[i % byRemainder.length].index] += 1;
    }

    peek.forEach((unit, index) => {
      const adjusted = cents[index] / 100;
      const list = consumedByLine.get(unit.lineIndex) || [];
      list.push({
        originalUnitPrice: unit.unitPrice,
        adjustedUnitPrice: adjusted,
        bundleId: bundle.id,
        bundleName: bundle.name,
      });
      consumedByLine.set(unit.lineIndex, list);
    });

    result.bundleDiscount = money(result.bundleDiscount + saving);
    result.applications.push({
      bundleId: bundle.id,
      name: bundle.name,
      bundlePrice: bundle.bundlePrice,
      sets,
      normalPrice: money(normalTotal),
      saving,
    });
  }

  // Fold adjustments back into whole cart lines. `unitPrice` here is a blended
  // display value; `lineTotal` is what the order endpoint stores.
  result.lineAdjustments = new Map();
  for (const line of safeLines) {
    const consumed = consumedByLine.get(line.index) || [];
    const remaining = line.qty - consumed.length;
    const adjustedSum = money(consumed.reduce((sum, u) => sum + u.adjustedUnitPrice, 0));
    const normalSum = money(consumed.reduce((sum, u) => sum + u.originalUnitPrice, 0));
    const lineTotal = money(adjustedSum + remaining * line.unitPrice);
    result.lineAdjustments.set(line.index, {
      unitPrice: line.qty > 0 ? money(lineTotal / line.qty) : line.unitPrice,
      lineTotal,
      bundleDiscount: money(normalSum - adjustedSum),
      bundleIds: [...new Set(consumed.map((u) => u.bundleId))],
    });
  }

  return result;
}

function validateCouponPayload(d) {
  const errors = [];
  const code = str(d.code).trim().toUpperCase();
  const type = str(d.type) === 'fixed' ? 'fixed' : 'percentage';

  // Accept either column name; the canonical `value` wins when both are given.
  const rawValue = (d.value !== undefined && d.value !== null && d.value !== '')
    ? d.value
    : d.discountValue;
  const value = numInRange(rawValue, 0, 1000000);
  const startDate = str(d.startDate);
  const endDate = str(d.endDate);
  const usageLimit = intInRange(d.usageLimit, 0, 1000000);

  // Optional constraints. Missing / empty / 0 ⇒ disabled.
  let minOrderAmount = 0;
  if (d.minOrderAmount !== undefined && d.minOrderAmount !== null && d.minOrderAmount !== '') {
    const n = numInRange(d.minOrderAmount, 0, 10000000);
    if (n === null) errors.push('A valid minimum order amount is required');
    else minOrderAmount = n;
  }
  let maxDiscount = null;
  if (d.maxDiscount !== undefined && d.maxDiscount !== null && d.maxDiscount !== '') {
    const n = numInRange(d.maxDiscount, 0, 10000000);
    if (n === null) errors.push('A valid maximum discount is required');
    else if (n > 0) maxDiscount = n;
  }

  if (!COUPON_CODE_RE.test(code)) errors.push('A valid coupon code is required');
  if (value === null || value <= 0) errors.push('A valid discount value is required');
  if (type === 'percentage' && value !== null && value > 100) {
    errors.push('Percentage discount cannot exceed 100');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    errors.push('Valid start/end dates are required');
  }
  if (endDate && startDate && endDate < startDate) errors.push('End date must be after the start date');
  if (usageLimit === null) errors.push('A valid usage limit is required');
  if (errors.length) return null;

  return {
    code,
    type,
    value,
    // Mirror into the legacy column so every reader agrees.
    discountValue: value,
    startDate,
    endDate,
    usageLimit,
    minOrderAmount,
    maxDiscount,
    active: d.active === undefined ? true : Boolean(d.active),
    description: str(d.description).replace(/[<>]/g, '').slice(0, 200),
  };
}

function validateUserPayload(u, { requirePassword }) {
  const errors = [];
  const name = cleanText(u.name, 2, 80);
  const email = str(u.email).trim().toLowerCase();
  const role = ['admin', 'manager', 'support'].includes(str(u.role)) ? str(u.role) : null;

  if (name === null) errors.push('A valid name is required');
  if (email.length > 200 || !EMAIL_RE.test(email)) errors.push('A valid email is required');
  if (!role) errors.push('A valid role is required');

  // SEC-C: 12+ characters for every NEW or CHANGED password. Existing
  // passwords are never forced to change — login does not use this validator.
  const MIN_PASSWORD = 12;
  let password = null;
  if (requirePassword) {
    password = str(u.password);
    if (password.length < MIN_PASSWORD || password.length > 128) {
      errors.push(`Password must be ${MIN_PASSWORD}-128 characters`);
    }
  } else if (u.password !== undefined && u.password !== null && u.password !== '') {
    password = str(u.password);
    if (password.length < MIN_PASSWORD || password.length > 128) {
      errors.push(`Password must be ${MIN_PASSWORD}-128 characters`);
    }
  }

  if (errors.length) return null;
  return { name, email, role, password };
}

const ORDER_STATUSES = ['Pending', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled'];

// ─── ORDER HELPERS ──────────────────────────────────────────────────────────

function generateOrderId() {
  const timestamp = Date.now().toString(36).toUpperCase();
  // crypto randomness (not Math.random) so ids cannot be predicted/raced.
  const random = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `ZSH-${timestamp}-${random}`;
}

function parseJsonField(value, fallback) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch (e) {
      return fallback;
    }
  }
  return value === undefined || value === null ? fallback : value;
}

function parseOrderRow(row) {
  if (!row) return null;
  return {
    ...row,
    items: parseJsonField(row.items, []),
    timestamps: parseJsonField(row.timestamps, {}),
  };
}

/** Masks customer PII for ID-only tracking lookups (no secure token). All
 * customer-identifying fields — including `phone` — are cleared so an order id
 * alone never exposes personal data. The secure `tk` link is required to view
 * the full record. */
function maskOrderForLimitedAccess(order) {
  return {
    ...order,
    customer: '',
    phone: '',
    phoneAlt: '',
    email: '',
    address: '',
    city: '',
    notes: '',
  };
}

// ─── TELEGRAM (server-side, secret token) ───────────────────────────────────

/** Converts a phone to an international dial string for https://wa.me/ links
 * (Egyptian 01x... → 20 1x..., "+2..." kept, otherwise "+20" is prepended). */
function waNumber(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (!d) return '';
  if (d.charAt(0) === '0') d = '20' + d.slice(1);
  else if (!d.startsWith('20')) d = '20' + d;
  return d;
}

/**
 * POST a message to the configured Telegram chat.
 *
 * The order messages are PLAIN TEXT by default: this text is forwarded to the
 * customer on WhatsApp, and a Markdown escaper would eat the `_` of an email
 * address and the `-` of an order id. Pass `parseMode: 'Markdown'` only for a
 * message that is deliberately formatted.
 *
 * `replyMarkup` becomes the inline keyboard (action buttons), keeping the
 * message body copyable without any URL inside it.
 */
async function sendTelegramNotification(messageText, options = {}) {
  const token = env('TELEGRAM_BOT_TOKEN');
  const chatId = env('TELEGRAM_CHAT_ID');
  if (!token || !chatId) {
    console.warn('Telegram notification skipped: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID not configured');
    return false;
  }
  const parseMode = options.parseMode === undefined ? null : options.parseMode;
  const clamped = clampBytes(String(messageText == null ? '' : messageText), TELEGRAM_MESSAGE_MAX_BYTES);
  const text = parseMode === 'Markdown'
    ? clamped.replace(/→/g, ':').replace(/_/g, '')
    : clamped;
  const body = { chat_id: chatId, text };
  if (parseMode) body.parse_mode = parseMode;
  if (options.replyMarkup && typeof options.replyMarkup === 'object') {
    body.reply_markup = options.replyMarkup;
  }
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  // The pending-order alert is sent AFTER the customer has been answered, so a
  // hung Telegram API can never hold or change that response.
  const timeoutMs = Number(options.timeoutMs);
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, init);
  return resp.ok;
}

// ─── ORDER NOTIFICATIONS (Telegram) ─────────────────────────────────────────
// Telegram is the only notification channel. Two templates, two audiences:
//
//   1. `buildOrderTelegramMessage` — the customer confirmation text. It is the
//      exact text the owner forwards on WhatsApp, so it is sent as PLAIN TEXT
//      (no parse_mode) and never through a Markdown escaper: an underscore in
//      an email or a hyphen in an order id must survive the copy untouched.
//   2. `buildOrderStatusMessage` — a short internal line for a status change or
//      a deletion. The owner does not forward it; it only has to be scannable.
//
// Every customer-controlled value goes through `safeLineText`, which collapses
// newlines and control characters, so a name or an address can never forge an
// extra order line or price.

const TELEGRAM_MESSAGE_MAX_BYTES = 3900; // hard API limit is 4096 characters
// The pending-order alert runs AFTER the customer has already been answered
// (owner decision 2026-11-10), so it may take a little longer than a normal
// post-commit notification without making anybody wait.
const ORDER_ALERT_TIMEOUT_MS = 4000;
// A transient stall must not lose the only record of an unsaved order: one
// retry, after a short pause, inside the same invocation.
const ORDER_ALERT_ATTEMPTS = 2;
const ORDER_ALERT_RETRY_DELAY_MS = 400;
// The common order is far below this; the byte clamp at send time trims
// pathological carts instead of losing the whole notification.
const ORDER_ITEM_MAX = 50;

/** Status → Arabic label for the short internal update. Unknown statuses fall
 * back to a neutral package icon so a future status never breaks a message. */
const ORDER_STATUS_TEXT = {
  Pending: { emoji: '🛍️', label: 'طلب جديد', line: 'قيد المراجعة' },
  Confirmed: { emoji: '🟢', label: 'تم تأكيد الطلب', line: 'تم تأكيد الطلب' },
  Processing: { emoji: '⚙️', label: 'جاري تجهيز الطلب', line: 'قيد التجهيز' },
  Shipped: { emoji: '🚚', label: 'تم شحن الطلب', line: 'تم الشحن' },
  Delivered: { emoji: '✅', label: 'تم توصيل الطلب', line: 'تم التوصيل' },
  Edited: { emoji: '✏️', label: 'تم تعديل الطلب', line: 'تم تعديل البيانات' },
  Cancelled: { emoji: '🚫', label: 'تم إلغاء الطلب', line: 'ملغي' },
  Deleted: { emoji: '🔴', label: 'تم حذف الطلب', line: 'محذوف' },
  Failed: { emoji: '⚠️', label: 'طلب لم يُحفظ', line: 'لم يُحفظ في قاعدة البيانات' },
};

// Arabic reason shown in the failure alert. The raw database error is never
// sent (and never logged): the owner only needs to know which step failed.
const ORDER_FAILURE_REASONS = {
  product_lookup: 'تعذر قراءة بيانات المنتجات من قاعدة البيانات',
  coupon_lookup: 'تعذر التحقق من كود الخصم',
  save_failed: 'تعذر حفظ الأوردر في قاعدة البيانات',
  unexpected: 'خطأ غير متوقع في السيرفر',
};

/** UTF-8 size of a string. */
function byteLength(value) {
  return Buffer.byteLength(String(value == null ? '' : value), 'utf8');
}

/** Truncate to a UTF-8 byte budget without splitting an emoji/surrogate pair. */
function clampBytes(value, maxBytes) {
  const text = String(value == null ? '' : value);
  if (byteLength(text) <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

/** Single-line, length-capped, control-character-free text.
 *
 * Every customer-controlled value goes through this: a newline in a name or an
 * address could otherwise fake extra order lines or prices. Markdown characters
 * are NOT removed — these messages are plain text, and `_`/`-` are legitimate
 * parts of an email address or an order id.
 */
function safeLineText(value, maxChars) {
  const cleaned = String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\u2028\u2029\uFEFF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let out = '';
  let count = 0;
  for (const ch of cleaned) {
    if (count >= maxChars) break;
    out += ch;
    count += 1;
  }
  return out;
}

/** "1,865 EGP" — one formatter everywhere so the amount is unambiguous. */
function moneyEGP(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n)} EGP`;
}

/** Order date/time in Cairo time, e.g. "05 Nov 2026, 2:15 PM". Falls back to
 * the stored date-only value when `timestamps.created` is missing. */
function orderDateText(createdAt, fallbackDate) {
  const created = createdAt ? new Date(createdAt) : null;
  if (created && !Number.isNaN(created.getTime())) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Cairo',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).formatToParts(created);
      const get = (type) => {
        const part = parts.find((p) => p.type === type);
        return part ? part.value : '';
      };
      const hour = String(Number(get('hour')) || 12);
      const period = get('dayPeriod').toUpperCase().replace(/\./g, '');
      const text = `${get('day')} ${get('month')} ${get('year')}, ${hour}:${get('minute')} ${period}`.trim();
      if (text) return text;
    } catch (e) {
      /* fall through to the date-only value */
    }
  }
  const dateOnly = safeLineText(fallbackDate, 20);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly);
  if (m) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const idx = Number(m[2]) - 1;
    if (idx >= 0 && idx < 12) return `${m[3]} ${months[idx]} ${m[1]}`;
  }
  return dateOnly;
}

/** One line per item: "• Silk Abaya (M / Black) × 1 — 1,300 EGP".
 * The price is the server-computed line total. Missing product data (a failed
 * database read) still produces a readable line instead of dropping the item. */
function orderItemLines(items, limit = ORDER_ITEM_MAX) {
  const list = Array.isArray(items) ? items : [];
  const shown = list.slice(0, Math.max(0, limit));
  const lines = [];
  for (const item of shown) {
    if (!item || typeof item !== 'object') continue;
    const name = safeLineText(item.name, 70) || `منتج #${Math.max(0, Math.trunc(Number(item.productId) || 0))}`;
    const variant = [safeLineText(item.size, 18), safeLineText(item.color, 18)]
      .filter(Boolean)
      .join(' / ');
    const qty = Math.max(1, Math.min(999, Math.trunc(Number(item.qty) || 1)));
    const lineTotal = Number(item.price);
    const amount = Number.isFinite(lineTotal) ? ` — ${moneyEGP(lineTotal)}` : '';
    lines.push(`• ${name}${variant ? ` (${variant})` : ''} × ${qty}${amount}`);
  }
  const hidden = list.length - shown.length;
  if (hidden > 0) {
    lines.push(`• +${hidden} more item${hidden === 1 ? '' : 's'}`);
  }
  return lines;
}

/**
 * Bundle benefit persisted on an order. `discount` is coupon-only because the
 * atomic RPC revalidates it against the locked coupon row, so every
 * customer-facing view must derive the bundle saving from the stored line
 * metadata instead of reading live catalogue prices.
 */
function orderBundleSummary(order = {}) {
  const items = Array.isArray(order.items) ? order.items : [];
  let saving = 0;
  const names = [];
  for (const item of items) {
    const value = Number(item && item.bundleDiscount);
    if (Number.isFinite(value) && value > 0) saving = money(saving + value);
    const rawNames = item && item.bundleNames;
    if (Array.isArray(rawNames)) {
      for (const raw of rawNames) {
        const name = safeLineText(raw, 60);
        if (name && !names.includes(name)) names.push(name);
      }
    }
  }
  const subtotal = Number(order.subtotal);
  return {
    saving,
    names,
    originalSubtotal: money((Number.isFinite(subtotal) ? subtotal : 0) + saving),
  };
}

/**
 * Customer confirmation message — the exact text the owner sends on WhatsApp.
 *
 * Sources, in order: the order row, then `tracking_url`/`trackingUrl`, then the
 * explicit `trackingUrl` argument. `shippingCost` is not stored on the order
 * row (it is derived from the city), so it is derived again when absent.
 */
function buildOrderTelegramMessage(order = {}, trackingUrl, options = {}) {
  const amountsFromClient = options.amountsFromClient === true;
  // Only the figures that the database normally recomputes are marked. Shipping
  // is always server-derived from the city, so it stays unmarked.
  const clientLabel = amountsFromClient ? ' (حسب العميل، غير مؤكد)' : '';
  const orderId = safeLineText(order.id, 48);
  const nameText = safeLineText(order.customer, 60);
  const phoneText = safeLineText(order.phone, 24);
  const phoneAltText = safeLineText(order.phoneAlt, 24);
  const emailText = safeLineText(order.email, 120);
  const cityText = safeLineText(order.city, 40);
  const addressText = safeLineText(order.address, 220);
  const notesText = safeLineText(order.notes, 260);
  const discountCodeText = safeLineText(order.discountCode, 30);
  const bundleSummary = orderBundleSummary(order);
  const subtotal = Number.isFinite(Number(order.subtotal)) ? Number(order.subtotal) : 0;
  const discount = Number.isFinite(Number(order.discount)) ? Number(order.discount) : 0;
  const total = Number.isFinite(Number(order.total)) ? Number(order.total) : 0;
  // One split drives both the totals summary and the payment block, so the
  // figure the customer is asked to transfer is the same fee printed above.
  const split = advancePaymentSplit({
    city: cityText,
    subtotal,
    total,
    discount,
    shippingCost: order.shippingCost,
  });
  const shipping = split.shipping;
  const track = String(order.tracking_url || order.trackingUrl || trackingUrl || '').trim();
  const wa = phoneText ? waNumber(phoneText) : '';
  const firstName = nameText.split(/\s+/)[0];

  const lines = [];
  lines.push(`السلام عليكم أ/ ${firstName || 'عميلنا العزيز'} 👋`);
  lines.push('مع حضرتك فريق ZASHM. حابين نأكد مع حضرتك تفاصيل الأوردر قبل الشحن.');
  lines.push('');

  lines.push('👤 بيانات العميل');
  if (nameText) lines.push(`• الاسم: ${nameText}`);
  if (phoneText) lines.push(`• الهاتف: ${phoneText}`);
  if (phoneAltText) lines.push(`• هاتف بديل: ${phoneAltText}`);
  if (emailText) lines.push(`• الإيميل: ${emailText}`);
  lines.push('');

  lines.push('📍 عنوان الشحن');
  lines.push(`• المدينة: ${cityText || 'غير محدد'}`);
  if (addressText) lines.push(`• العنوان: ${addressText}`);
  if (notesText) lines.push(`• ملاحظات: ${notesText}`);
  lines.push('');

  lines.push('🛍️ المنتجات');
  const itemLines = orderItemLines(order.items, ORDER_ITEM_MAX);
  lines.push(...(itemLines.length ? itemLines : ['لا توجد منتجات']));
  lines.push('');

  lines.push('💰 ملخص الحساب');
  if (bundleSummary.saving > 0) {
    lines.push(`• المجموع قبل خصم الباندل: ${moneyEGP(bundleSummary.originalSubtotal)}${clientLabel}`);
    const offer = bundleSummary.names.length ? ` (${bundleSummary.names.join(' + ')})` : '';
    lines.push(`• خصم الباندل${offer}: − ${moneyEGP(bundleSummary.saving)}${clientLabel}`);
  }
  lines.push(`• المجموع الفرعي: ${moneyEGP(subtotal)}${clientLabel}`);
  // Free shipping is a benefit the customer earned, so the summary names it
  // instead of silently dropping the row. The threshold (subtotal >= 2,500)
  // is what makes it free; a zero shipping figure on a smaller order (or one
  // without a city) is not a promise, so it stays omitted as before.
  if (Number.isFinite(shipping) && shipping > 0) {
    lines.push(`• الشحن: ${moneyEGP(shipping)}`);
  } else if (split.freeShipping) {
    lines.push('• الشحن: مجاني 🎉');
  }
  if (discountCodeText) lines.push(`• كود الخصم: ${discountCodeText}`);
  if (discount > 0) lines.push(`• قيمة الخصم: ${moneyEGP(discount)}${clientLabel}`);
  lines.push(`• الإجمالي: ${moneyEGP(total)}${clientLabel}`);
  lines.push('');

  // The customer is asked to pay the shipping (or the confirmation deposit)
  // before we prepare the order, then the rest on delivery. This is the same
  // text the owner forwards on WhatsApp, so the request must name the amount
  // and the cash-in line. An unrecorded pending order (skipPayment) and a
  // client-priced alert must not ask for money that the team cannot verify.
  // A status-change re-send (Processing / Shipped / Delivered / Cancelled) is
  // not a new order: it must never ask an already-collected order to pay again.
  const advanceStatus = String(order.status || '').trim().toLowerCase();
  const statusAllowsAdvance = advanceStatus === ''
    || advanceStatus === 'pending'
    || advanceStatus === 'confirmed';
  const askForAdvance = options.skipPayment !== true
    && !amountsFromClient
    && statusAllowsAdvance
    && split.dueNow > 0;
  if (askForAdvance) {
    lines.push('💳 الدفع قبل التجهيز');
    lines.push(split.kind === 'deposit'
      ? `• المطلوب الآن: ${moneyEGP(split.dueNow)} (عربون تأكيد — يتخصم من الإجمالي)`
      : `• المطلوب الآن: ${moneyEGP(split.dueNow)} (الشحن مقدمًا)`);
    if (split.dueOnDelivery > 0) {
      lines.push(`• المتبقي عند الاستلام: ${moneyEGP(split.dueOnDelivery)}`);
    }
    lines.push(`• فودافون كاش / إنستاباي: ${ADVANCE_PAYMENT_NUMBER}`);
    lines.push('• بعد التحويل ابعت صورة للدفع');
    lines.push('');
  }

  if (track) {
    lines.push('🚚 تتبع الأوردر');
    lines.push(track.slice(0, 300));
  }
  if (orderId) lines.push(`• رقم الطلب: ${orderId}`);
  lines.push('');

  if (askForAdvance) {
    lines.push('✏️ ولو حابب تعدل أي حاجة ف البينات أو تضيف منتج زيادة قولنا قبل شحن الأوردر وإحنا هنعدلها.');
  } else {
    lines.push('لو البيانات دي مظبوطة، ردّ علينا بـ ✅ ونكمّل التجهيز والشحن.');
    lines.push('✏️ ولو حابب تعدل أي حاجة أو تضيف منتج زيادة قولنا قبل شحن الأوردر وإحنا هنعدلها.');
  }

  return lines.join('\n');
}

// Only the two terminal outcomes are worth a Telegram alert. Intermediate
// transitions (Confirmed → Processing → Shipped) are routine admin work and
// would otherwise ping the owner several times for the same order. Deletion and
// edits keep their own alerts because they change more than the status.
const STATUS_CHANGE_ALERT_STATUSES = ['Cancelled', 'Delivered'];

function shouldNotifyStatusChange(status) {
  return STATUS_CHANGE_ALERT_STATUSES.includes(String(status == null ? '' : status).trim());
}

/** Short internal update for a status change or a deletion. Deliberately not
 * the customer text: the owner does not forward it, and a "تم الشحن" line must
 * never be pasted into a customer chat as if it were the confirmation. */
function buildOrderStatusMessage(order = {}, status) {
  const rawStatus = String(status == null ? '' : status).trim();
  const style = Object.prototype.hasOwnProperty.call(ORDER_STATUS_TEXT, rawStatus)
    ? ORDER_STATUS_TEXT[rawStatus]
    : { emoji: '📦', label: 'تحديث الطلب', line: safeLineText(rawStatus, 40) || 'قيد المراجعة' };
  const orderId = safeLineText(order.id, 48);
  const nameText = safeLineText(order.customer, 60);
  const total = Number(order.total);
  const itemLines = orderItemLines(order.items, ORDER_ITEM_MAX);

  const lines = [`${style.emoji} ZASHM | ${style.label}`];
  if (orderId) lines.push(`• رقم الطلب: ${orderId}`);
  if (nameText) lines.push(`• العميل: ${nameText}`);
  // A delivered order is followed up on WhatsApp, so that alert carries the
  // customer's number. The routine status lines stay minimal.
  if (rawStatus === 'Delivered') {
    const phoneText = safeLineText(order.phone || order.phoneAlt, 24);
    if (phoneText) lines.push(`• الهاتف: ${phoneText}`);
  }
  lines.push(`• الحالة: ${style.line}`);
  if (itemLines.length) {
    lines.push('🛍️ المنتجات');
    lines.push(...itemLines);
  }
  if (Number.isFinite(total)) lines.push(`• الإجمالي: ${moneyEGP(total)}`);
  return lines.join('\n');
}

/** One diff line for an edited item, e.g. "Silk Abaya (M / Black) × 2 — 2,600 EGP". */
function orderEditLineText(line) {
  const variant = [line.size, line.color].filter(Boolean).join(' / ');
  const amount = line.price === null ? '' : ` — ${moneyEGP(line.price)}`;
  return `${line.name}${variant ? ` (${variant})` : ''} × ${line.qty}${amount}`;
}

/** Group order lines by product + size + colour, summing duplicates. */
function orderEditLineMap(items) {
  const map = new Map();
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || typeof item !== 'object') continue;
    const pid = Number(item.productId);
    const productId = Number.isFinite(pid) ? pid : 0;
    const size = safeLineText(item.size, 20);
    const color = safeLineText(item.color, 20);
    const key = `${productId}|${size}|${color}`;
    const qty = Math.max(1, Math.min(999, Math.trunc(Number(item.qty) || 1)));
    const rawPrice = Number(item.price);
    const price = Number.isFinite(rawPrice) ? rawPrice : null;
    const existing = map.get(key);
    if (existing) {
      existing.qty += qty;
      existing.price = existing.price === null || price === null
        ? null
        : existing.price + price;
      continue;
    }
    map.set(key, {
      key,
      name: safeLineText(item.name, 60) || `منتج #${productId}`,
      size,
      color,
      qty,
      price,
    });
  }
  return map;
}

/**
 * Internal edit alert. Unlike `buildOrderStatusMessage`, this says exactly what
 * the owner changed: customer fields as `old → new`, added/removed items with
 * size/colour/quantity/line price, quantity changes, coupon and shipping
 * changes, and the total before/after. It is still the SHORT internal template
 * (plain text, no customer greeting), never the customer confirmation text.
 */
function buildOrderEditMessage(before = {}, after = {}) {
  const lines = ['✏️ ZASHM | تم تعديل الطلب'];
  const orderId = safeLineText(after.id || before.id, 48);
  if (orderId) lines.push(`• رقم الطلب: ${orderId}`);
  const customer = safeLineText(after.customer || before.customer, 60);
  if (customer) lines.push(`• العميل: ${customer}`);

  // ── customer / address fields ──────────────────────────────────────────────
  const dataFields = [
    ['الاسم', 'customer', 80],
    ['الهاتف', 'phone', 24],
    ['الهاتف البديل', 'phoneAlt', 24],
    ['الإيميل', 'email', 120],
    ['المحافظة', 'city', 40],
    ['العنوان', 'address', 220],
    ['الملاحظات', 'notes', 200],
  ];
  const dataChanges = [];
  for (const [label, key, maxChars] of dataFields) {
    const oldValue = safeLineText(before[key], maxChars) || '—';
    const newValue = safeLineText(after[key], maxChars) || '—';
    if (oldValue !== newValue) dataChanges.push(`• ${label}: ${oldValue} → ${newValue}`);
  }
  if (dataChanges.length) {
    lines.push('', '📝 تعديلات البيانات:');
    lines.push(...dataChanges.slice(0, 10));
    if (dataChanges.length > 10) lines.push(`• +${dataChanges.length - 10} تعديل آخر`);
  }

  // ── item diff: added / removed / quantity changed ──────────────────────────
  const beforeLines = orderEditLineMap(before.items);
  const afterLines = orderEditLineMap(after.items);
  const keys = new Set([...beforeLines.keys(), ...afterLines.keys()]);
  const itemChanges = [];
  for (const key of keys) {
    const oldLine = beforeLines.get(key);
    const newLine = afterLines.get(key);
    if (!oldLine && newLine) {
      itemChanges.push(`• إضافة: ${orderEditLineText(newLine)}`);
      continue;
    }
    if (oldLine && !newLine) {
      itemChanges.push(`• حذف: ${orderEditLineText(oldLine)}`);
      continue;
    }
    if (oldLine && newLine && oldLine.qty !== newLine.qty) {
      const variant = [newLine.size, newLine.color].filter(Boolean).join(' / ');
      const name = newLine.name || oldLine.name;
      const oldAmount = oldLine.price === null ? '' : ` — ${moneyEGP(oldLine.price)}`;
      const newAmount = newLine.price === null ? '' : ` — ${moneyEGP(newLine.price)}`;
      itemChanges.push(
        `• الكمية: ${name}${variant ? ` (${variant})` : ''} × ${oldLine.qty}${oldAmount} → × ${newLine.qty}${newAmount}`
      );
      continue;
    }
    // Same quantity but a different line price (the product price changed
    // between placement and the edit).
    if (oldLine && newLine
        && oldLine.price !== null && newLine.price !== null
        && oldLine.price !== newLine.price) {
      const variant = [newLine.size, newLine.color].filter(Boolean).join(' / ');
      const name = newLine.name || oldLine.name;
      itemChanges.push(
        `• السعر: ${name}${variant ? ` (${variant})` : ''} — ${moneyEGP(oldLine.price)} → ${moneyEGP(newLine.price)}`
      );
    }
  }
  if (itemChanges.length) {
    lines.push('', '🛒 تعديلات المنتجات:');
    lines.push(...itemChanges.slice(0, 20));
    if (itemChanges.length > 20) lines.push(`• +${itemChanges.length - 20} تعديل آخر`);
  }

  // ── coupon, shipping and totals ────────────────────────────────────────────
  const moneyChanges = [];
  const oldCode = safeLineText(before.discountCode, 30).toUpperCase();
  const newCode = safeLineText(after.discountCode, 30).toUpperCase();
  if (oldCode !== newCode) {
    if (!oldCode) moneyChanges.push(`• الكوبون: تمت إضافة ${newCode}`);
    else if (!newCode) moneyChanges.push(`• الكوبون: تم حذف ${oldCode}`);
    else moneyChanges.push(`• الكوبون: ${oldCode} → ${newCode}`);
  }

  const oldDiscount = Number(before.discount);
  const newDiscount = Number(after.discount);
  if (Number.isFinite(oldDiscount) && Number.isFinite(newDiscount) && oldDiscount !== newDiscount) {
    moneyChanges.push(`• الخصم: ${moneyEGP(oldDiscount)} → ${moneyEGP(newDiscount)}`);
  }

  const oldShipping = getShippingCost(before.city, before.subtotal);
  const newShipping = getShippingCost(after.city, after.subtotal);
  if (oldShipping !== newShipping) {
    moneyChanges.push(`• الشحن: ${moneyEGP(oldShipping)} → ${moneyEGP(newShipping)}`);
  }

  const oldTotal = Number(before.total);
  const newTotal = Number(after.total);
  if (Number.isFinite(oldTotal) && Number.isFinite(newTotal) && oldTotal !== newTotal) {
    moneyChanges.push(`• الإجمالي قبل: ${moneyEGP(oldTotal)}`);
    moneyChanges.push(`• الإجمالي بعد: ${moneyEGP(newTotal)}`);
    const diff = newTotal - oldTotal;
    moneyChanges.push(`• الفرق: ${diff > 0 ? '+' : '−'}${moneyEGP(Math.abs(diff))}`);
  }
  if (moneyChanges.length) {
    lines.push('', '💰 الحساب:');
    lines.push(...moneyChanges.slice(0, 12));
  }

  if (!dataChanges.length && !itemChanges.length && !moneyChanges.length) {
    lines.push('', 'لا توجد تغييرات في البيانات أو المنتجات.');
  }
  return lines.join('\n');
}

/** wa.me deep link, optionally pre-filling the message. Returns '' when the
 * phone number cannot be normalised, so callers never render a dead link. */
function whatsAppDeepLink(phone, text) {
  const number = waNumber(phone);
  if (!number) return '';
  const suffix = text ? `?text=${encodeURIComponent(String(text))}` : '';
  return `https://wa.me/${number}${suffix}`;
}

/** Pre-filled WhatsApp message. Carries the customer confirmation in a form
 * that fits Telegram's 2048-character button-URL limit, so the button opens
 * the WhatsApp app directly with the message already typed — no browser
 * redirect, no "Do you want to open…" prompt. The exact, full text still ships
 * in the notification body and is also available via the "نسخ الرسالة كاملة"
 * copy button. Optional fields are dropped (in priority order) when the
 * message would otherwise exceed the budget. */
function buildWhatsAppPrefillMessage(order = {}, trackingUrl) {
  const nameText = safeLineText(order.customer, 60);
  const phoneText = safeLineText(order.phone, 24);
  const phoneAltText = safeLineText(order.phoneAlt, 24);
  const emailText = safeLineText(order.email, 120);
  const cityText = safeLineText(order.city, 40);
  const addressText = safeLineText(order.address, 220);
  const notesText = safeLineText(order.notes, 260);
  const discountCodeText = safeLineText(order.discountCode, 30);
  const total = Number(order.total);
  const discount = Number(order.discount);
  const track = String(order.tracking_url || order.trackingUrl || trackingUrl || '').trim();
  const firstName = nameText.split(/\s+/)[0];
  const itemLines = orderItemLines(order.items, ORDER_ITEM_MAX);
  const money = (v) => (Number.isFinite(Number(v)) ? `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(v))} EGP` : '');

  const build = (opts) => {
    const lines = [];
    lines.push(`السلام عليكم أ/ ${firstName || 'عميلنا العزيز'} 👋`);
    lines.push('مع حضرتك فريق ZASHM. حابين نأكد مع حضرتك تفاصيل الأوردر قبل الشحن.');
    lines.push('');
    lines.push('👤 بيانات العميل');
    if (nameText) lines.push(`• الاسم: ${nameText}`);
    if (phoneText) lines.push(`• الهاتف: ${phoneText}`);
    if (opts.phoneAlt && phoneAltText) lines.push(`• هاتف بديل: ${phoneAltText}`);
    if (opts.email && emailText) lines.push(`• الإيميل: ${emailText}`);
    lines.push('');
    lines.push('📍 عنوان الشحن');
    if (cityText) lines.push(`• المدينة: ${cityText}`);
    if (opts.address && addressText) lines.push(`• العنوان: ${addressText}`);
    if (opts.notes && notesText) lines.push(`• ملاحظات: ${notesText}`);
    lines.push('');
    lines.push('🛍️ المنتجات');
    lines.push(...(itemLines.length ? itemLines : ['لا توجد منتجات']));
    lines.push('');
    if (Number.isFinite(total)) {
      let summary = `💰 الإجمالي: ${money(total)}`;
      if (discountCodeText && discount > 0) summary += ` (خصم ${discountCodeText} ${money(discount)})`;
      lines.push(summary);
    }
    lines.push('');
    if (track) {
      lines.push('🚚 تتبع الأوردر');
      lines.push(track.slice(0, 300));
    }
    if (order.id) lines.push(`• رقم الطلب: ${safeLineText(order.id, 48)}`);
    lines.push('');
    lines.push('لو البيانات دي مظبوطة، ردّ علينا بـ ✅');
    return lines.join('\n');
  };

  const num = waNumber(order && order.phone);
  const budget = 1980;
  const fits = (msg) => (`https://wa.me/${num}?text=${encodeURIComponent(msg)}`).length <= budget;
  const variants = [
    { phoneAlt: true, email: true, address: true, notes: true },
    { phoneAlt: true, email: true, address: true, notes: false },
    { phoneAlt: true, email: true, address: false, notes: false },
    { phoneAlt: true, email: false, address: false, notes: false },
    { phoneAlt: false, email: false, address: false, notes: false },
  ];
  for (const v of variants) {
    const msg = build(v);
    if (fits(msg)) return msg;
  }
  const full = build(variants[variants.length - 1]);
  let out = '';
  for (const ch of full) {
    if ((`https://wa.me/${num}?text=${encodeURIComponent(out + ch)}`).length > budget) break;
    out += ch;
  }
  return out;
}

/** Signed link that opens the owner's WhatsApp with the confirmation message
 * already typed. The full message is ~1.2 KB of Arabic; percent-encoding it
 * directly would blow past Telegram's button-URL limit, so the button points at
 * this short redirect and the text is built on tap.
 */
function whatsAppConfirmLink(orderId) {
  const id = String(orderId == null ? '' : orderId).trim();
  if (!id) return '';
  try {
    const base = PUBLIC_BASE_URL().replace(/\/+$/, '');
    return `${base}/api/orders?track=${encodeURIComponent(id)}`
      + `&tk=${encodeURIComponent(trackToken(id))}&wa=1`;
  } catch (e) {
    // No SESSION_SECRET (or signing failed): drop the button rather than
    // shipping a dead link.
    return '';
  }
}

/** Inline keyboard for a notification. The customer text stays clean; actions
 * live in buttons, so copying the message never drags an admin URL with it. */
function buildOrderTelegramActions(order = {}, trackingUrl, { includeWhatsApp = true } = {}) {
  const rows = [];
  const primary = [];
  if (includeWhatsApp) {
    // Use the signed redirect so the FULL customer message (identical to the
    // one sent on Telegram) is pre-filled. Owner decision 2026-11-24 restored
    // this behaviour; a direct wa.me button URL cannot carry the full message
    // (Telegram caps it at 2048 chars).
    const confirmLink = whatsAppConfirmLink(order.id);
    if (confirmLink) primary.push({ text: '💬 واتساب بالرسالة جاهزة', url: confirmLink });
  }
  const track = String(order.tracking_url || order.trackingUrl || trackingUrl || '').trim();
  if (track) primary.push({ text: '🔗 صفحة الأوردر', url: track });
  if (includeWhatsApp) {
    const orderId = safeLineText(order && order.id, 48);
    // copy_text.text is capped at 256 chars by Telegram, so only the short
    // order id can be offered here; the full message is copied from the body.
    if (orderId) primary.push({ text: '📋 نسخ رقم الطلب', copy_text: { text: orderId } });
  }
  if (primary.length) rows.push(primary);
  rows.push([{
    text: '🛠 لوحة الطلبات',
    url: `${PUBLIC_BASE_URL().replace(/\/+$/, '')}/admin?tab=orders`,
  }]);
  return { inline_keyboard: rows };
}

/**
 * WhatsApp message the owner sends after a delivery: a short, warm request for
 * the customer's opinion on what arrived. Deliberately small — a direct wa.me
 * link must stay inside Telegram's 2048-character button-URL limit.
 */
function buildOrderFeedbackMessage(order = {}) {
  const nameText = safeLineText(order.customer, 60);
  const firstName = nameText.split(/\s+/)[0];
  const items = Array.isArray(order.items)
    ? order.items.filter((item) => item && typeof item === 'object')
    : [];
  const singleItem = items.length === 1 ? safeLineText(items[0].name, 60) : '';
  const subject = singleItem || (items.length > 1 ? 'المنتجات اللي طلبتها' : 'المنتج');

  const lines = [];
  lines.push(`السلام عليكم أ/ ${firstName || 'عميلنا العزيز'} 👋`);
  lines.push('مع حضرتك فريق ZASHM. أتمنى إن الأوردر يكون وصلك بالسلامة وإن كل حاجة عجبتك.');
  lines.push('');
  lines.push(`حابين ناخد رأيك في ${subject}: الجودة والمقاس والتجربة بشكل عام.`);
  return lines.join('\n');
}

/**
 * Inline keyboard for a delivered order: the usual order buttons plus a
 * one-tap chat with the customer, pre-filled with the feedback request. The
 * button is dropped when the phone number cannot be normalised, so the owner
 * never gets a dead link.
 */
function buildOrderFeedbackActions(order = {}, trackingUrl) {
  const actions = buildOrderTelegramActions(order, trackingUrl, { includeWhatsApp: false });
  const link = whatsAppDeepLink(order.phone || order.phoneAlt, buildOrderFeedbackMessage(order));
  if (link) {
    actions.inline_keyboard.unshift([{ text: '💬 اطلب رأي العميل على واتساب', url: link }]);
  }
  return actions;
}

/**
 * Owner alert for an order the database never received.
 *
 * Owner decision (2026-11-22, superseding 2026-11-10): while the database is
 * down the storefront answers 202 "we received your order and will confirm it
 * shortly", so this message is the ONLY record of the sale. It carries the same
 * body the owner normally forwards — buildOrderTelegramMessage() — with a
 * banner saying the order was not stored and the exact pending line the
 * customer saw. No fake confirmation is ever shown to the shopper.
 *
 * When the database could not be read, the amounts are what the customer saw on
 * the checkout page. They are labelled as such and never used for charging: a
 * stored order is always priced from the database.
 */
function buildPendingOrderMessage(order = {}, options = {}) {
  const reasonText = ORDER_FAILURE_REASONS[String(options.reason || '')] || ORDER_FAILURE_REASONS.unexpected;
  const orderId = safeLineText(order.id, 48);
  const whenText = orderDateText(order.timestamps && order.timestamps.created);
  const amountsFromClient = options.amountsFromClient === true;

  const lines = [];
  lines.push('⚠️ ZASHM | تنبيه: الداتابيز معطّلة والأوردر لم يُسجَّل');
  if (orderId) lines.push(`🔖 المرجع: ${orderId}`);
  if (whenText) lines.push(`🕒 الوقت: ${whenText}`);
  lines.push(`📌 السبب: ${reasonText}`);
  lines.push('❗ العميل شاف رسالة «استلمنا طلبك وسنتأكد منه قريبًا». اتصل بيه وأكّد الأوردر يدويًا.');
  if (amountsFromClient) {
    lines.push('💡 الأسعار اللي تحت جاية من شاشة العميل (الداتابيز مش متاحة) — راجعها معاه قبل الشحن.');
  }
  lines.push('');
  lines.push('━━━━━━━━━━━━━━━━');
  lines.push('');
  // There is no stored row yet: never ask the customer to transfer money for an
  // order the team cannot verify in the database.
  lines.push(buildOrderTelegramMessage(order, '', { amountsFromClient, skipPayment: true }));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Inline keyboard for the pending-order alert. There is no database row, so
 * the signed tracking link and the "copy order id" hand-off used by a normal
 * notification would be dead: the WhatsApp button opens the customer's chat
 * directly with the confirmation text already typed. */
function buildPendingOrderActions(order = {}) {
  const rows = [];
  const primary = [];
  const prefill = buildWhatsAppPrefillMessage(order, '');
  const customerChat = whatsAppDeepLink(order.phone, prefill);
  if (customerChat) primary.push({ text: '💬 واتساب للعميل', url: customerChat });
  const orderId = safeLineText(order && order.id, 48);
  if (orderId) primary.push({ text: '📋 نسخ رقم الطلب', copy_text: { text: orderId } });
  if (primary.length) rows.push(primary);
  rows.push([{
    text: '🛠 لوحة الطلبات',
    url: `${PUBLIC_BASE_URL().replace(/\/+$/, '')}/admin?tab=orders`,
  }]);
  return { inline_keyboard: rows };
}

/** Send the pending-order alert to Telegram. Never throws: the customer has
 * already been answered when this runs.
 *
 * One retry on a transport failure or a non-2xx answer. A single stalled
 * connection (observed in the wild: the request hangs until the abort) would
 * otherwise lose the only record of a sale that the database never received —
 * the owner's highest priority. Total worst case is two bounded attempts. */
async function sendPendingOrderAlert(context = {}) {
  const order = context.order || {};
  const message = buildPendingOrderMessage(order, {
    reason: context.reason,
    amountsFromClient: context.amountsFromClient,
  });
  const replyMarkup = buildPendingOrderActions(order);
  let telegram = false;
  for (let attempt = 1; attempt <= ORDER_ALERT_ATTEMPTS; attempt += 1) {
    try {
      telegram = (await sendTelegramNotification(message, {
        timeoutMs: ORDER_ALERT_TIMEOUT_MS,
        parseMode: null,
        replyMarkup,
      })) === true;
    } catch (e) {
      safeLogError('Order pending alert failed', e, `attempt ${attempt}/${ORDER_ALERT_ATTEMPTS}`);
    }
    if (telegram) break;
    if (attempt < ORDER_ALERT_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, ORDER_ALERT_RETRY_DELAY_MS));
    }
  }
  if (!telegram) {
    console.error('Order pending alert could not be delivered after retries');
  }
  return { telegram, message };
}

// ─── STORAGE HELPERS ────────────────────────────────────────────────────────

const ALLOWED_IMAGE_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

function detectImageType(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  // ISO-BMFF: an MP4 also starts with `....ftyp`, so verify the actual brand
  // instead of accepting any ftyp box. AVIF uses major brand avif/avis (or a
  // compatible brand in the box's brand list).
  if (buf.length >= 16 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const size = Math.min(Number(buf.readUInt32BE(0)) || 0, buf.length, 256);
    const major = buf.toString('ascii', 8, 12);
    if (major === 'avif' || major === 'avis') return 'image/avif';
    for (let off = 16; off + 4 <= size; off += 4) {
      const brand = buf.toString('ascii', off, off + 4);
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }
  }
  return null;
}

function sanitizeStoragePath(path) {
  const p = String(path || '');
  if (!p || p.length > 512 || p.startsWith('/') || p.includes('\\')) return null;
  const segments = p.split('/');
  if (segments.some((segment) => !/^[A-Za-z0-9._ -]{1,120}$/.test(segment) || segment === '.' || segment === '..')) return null;
  if (!/\.(jpg|jpeg|png|webp|gif|avif)$/i.test(p)) return null;
  return p;
}

// ─── REVIEW PHOTOS (optional, customer-uploaded) ────────────────────────────
//
// Photos live in the existing public `products` bucket under `reviews/<id>/`,
// so the feature needs no new bucket and no browser-side storage policy: the
// browser never talks to Storage, the server writes with the service-role key.
// The database only ever stores the short object path
// (`product_reviews."photoPath"`), never the bytes, so the table stays tiny.
// The file name is 24 random hex characters, so a pending photo cannot be
// discovered by guessing a URL, and the public API only returns a URL for
// APPROVED reviews.

const REVIEW_PHOTO_BUCKET = 'products';
const REVIEW_PHOTO_PREFIX = 'reviews';
const REVIEW_PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;
const REVIEW_PHOTO_BODY_MAX = 2.2 * 1024 * 1024; // base64 body ceiling (~1.65MB decoded)
const REVIEW_PHOTO_MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** How long a cached "no" is trusted before the column is probed again. A warm
 * instance must notice the migration shortly after it is applied instead of
 * hiding the picker until the next cold start. */
const REVIEW_PHOTO_FALSE_TTL_MS = 60 * 1000;

/** True when the optional `photoPath` column has been added to the database.
 * "Yes" is cached for the life of the instance; "no" is re-probed after
 * REVIEW_PHOTO_FALSE_TTL_MS so a late migration takes effect quickly. Transient
 * failures are answered "no" for that request only and never cached. */
let _reviewPhotoColumnReady = null;
let _reviewPhotoProbedAt = 0;

async function reviewPhotosEnabled(sb, options = {}) {
  if (options && options.refresh) {
    _reviewPhotoColumnReady = null;
    _reviewPhotoProbedAt = 0;
  }
  const now = Date.now();
  if (_reviewPhotoColumnReady === true) return true;
  if (_reviewPhotoColumnReady === false && now - _reviewPhotoProbedAt < REVIEW_PHOTO_FALSE_TTL_MS) {
    return false;
  }
  try {
    const { error } = await sb.from('product_reviews').select('"photoPath"').limit(1);
    if (error && !isMissingColumnError(error, 'photoPath')) {
      // Transient (network, timeout, permissions being fixed): do not remember it.
      return false;
    }
    _reviewPhotoColumnReady = !error;
    _reviewPhotoProbedAt = now;
  } catch (e) {
    return false;
  }
  return _reviewPhotoColumnReady;
}

/** Test hook: forget the cached column probe. */
function resetReviewPhotoSupportCache() {
  _reviewPhotoColumnReady = null;
  _reviewPhotoProbedAt = 0;
}

function isMissingColumnError(error, column) {
  if (!error) return false;
  const message = String(error.message || error.details || '');
  return message.toLowerCase().includes(String(column).toLowerCase())
    && /column|does not exist/i.test(message);
}

/** `reviews/<productId>/<24 hex>.<ext>` — random, unguessable, one folder per
 * product so a single product's photos are easy to find and clean up. */
function newReviewPhotoPath(productId, ext) {
  const id = Number(productId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const suffix = String(ext || '').toLowerCase();
  if (!/^[a-z0-9]{2,5}$/.test(suffix)) return null;
  return `${REVIEW_PHOTO_PREFIX}/${id}/${crypto.randomBytes(12).toString('hex')}.${suffix}`;
}

/** Uploads a validated photo buffer. Returns the stored path, or null when the
 * upload failed — a review without its optional photo is still worth keeping,
 * so the caller decides what to tell the customer. */
async function uploadReviewPhoto(sb, productId, photo) {
  if (!photo || !Buffer.isBuffer(photo.buffer) || !photo.buffer.length) return null;
  const ext = REVIEW_PHOTO_MIME_EXT[photo.contentType];
  const path = newReviewPhotoPath(productId, ext);
  if (!path) return null;
  try {
    const { error } = await sb.storage
      .from(REVIEW_PHOTO_BUCKET)
      .upload(path, photo.buffer, {
        contentType: photo.contentType,
        cacheControl: 'public, max-age=31536000, immutable',
        upsert: false,
      });
    if (error) throw error;
    return path;
  } catch (e) {
    safeLogError('Review photo upload failed', e);
    return null;
  }
}

/** Removes one review photo. Only paths under `reviews/` are ever touched, so a
 * malformed or hostile `photoPath` can never delete a product image. */
async function removeReviewPhoto(sb, path) {
  const safe = sanitizeStoragePath(path);
  if (!safe || !safe.startsWith(`${REVIEW_PHOTO_PREFIX}/`)) return false;
  const { removed, failed } = await removeStorageFiles(sb, [safe]);
  if (failed.length) console.error('Review photo delete failed:', safe);
  return removed.length === 1;
}

/** Public URL for a stored review photo, or '' when the path is not ours. */
function reviewPhotoPublicUrl(sb, path) {
  const safe = sanitizeStoragePath(path);
  if (!safe || !safe.startsWith(`${REVIEW_PHOTO_PREFIX}/`)) return '';
  try {
    const { data } = sb.storage.from(REVIEW_PHOTO_BUCKET).getPublicUrl(safe);
    return (data && data.publicUrl) || '';
  } catch (e) {
    return '';
  }
}

// Only public objects from this configured Supabase project and products bucket
// can be cleaned up. External or similarly-shaped URLs are never guessed.
const PRODUCT_STORAGE_URL_RE = /\/storage\/v1\/object\/public\/products\/(.+)$/;

function filePathFromPublicUrl(url) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch (e) {
    return null;
  }
  let configuredHost;
  try {
    configuredHost = new URL(getSupabaseUrl()).hostname;
  } catch (e) {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== configuredHost) return null;
  const m = PRODUCT_STORAGE_URL_RE.exec(parsed.pathname);
  if (!m) return null;
  try {
    return sanitizeStoragePath(decodeURIComponent(m[1]));
  } catch (e) {
    return null;
  }
}

/** Collects every trusted storage path referenced by a product row. */
function pathsFromProductImageFields(row) {
  const paths = new Set();
  const push = (u) => {
    const p = filePathFromPublicUrl(u);
    if (p) paths.add(p);
  };
  if (row) {
    if (Array.isArray(row.images)) row.images.forEach(push);
    if (row.image) push(row.image);
    if (row.sizeGuide) push(row.sizeGuide);
  }
  return [...paths];
}

/** Paths referenced by products NOT in excludeIds (i.e. still owned by others). */
async function storagePathsUsedByOtherProducts(sb, excludeIds) {
  const excluded = new Set((excludeIds || []).map(String));
  const used = new Set();
  const productRows = await readAllRows(sb, 'products', 'id, images, image, sizeGuide');
  for (const row of productRows) {
    if (excluded.has(String(row.id))) continue;
    for (const path of pathsFromProductImageFields(row)) used.add(path);
  }
  const orders = await readAllRows(sb, 'orders', 'items');
  for (const order of orders) collectStoragePaths(order.items, used);
  return used;
}

async function readAllRows(sb, table, columns) {
  const rows = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    let query = sb.from(table).select(columns);
    if (typeof query.order === 'function') query = query.order('id', { ascending: true });
    const { data, error } = typeof query.range === 'function'
      ? await query.range(offset, offset + pageSize - 1)
      : await query;
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error(`Could not verify image references in ${table}.`);
    const page = data;
    rows.push(...page);
    if (page.length < pageSize || typeof query.range !== 'function') return rows;
    offset += page.length;
  }
}

function collectStoragePaths(value, paths) {
  if (typeof value === 'string') {
    const path = filePathFromPublicUrl(value);
    if (path) {
      paths.add(path);
      return;
    }
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error('Could not parse stored order items; image references were not changed.');
      }
      collectStoragePaths(parsed, paths);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry) => collectStoragePaths(entry, paths));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((entry) => collectStoragePaths(entry, paths));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isStorageObjectNotFound(error) {
  if (!error) return false;
  const status = Number(error.status || error.statusCode || 0);
  const msg = String((error.message || error.error || '') + ' ' + (error.name || '')).toLowerCase();
  if (status === 404) return true;
  return /(object not found|resource was not found|not found|does not exist|no such key|no such object)/.test(msg);
}

/**
 * Removes a set of storage files one by one. Every call is an explicit
 * `remove()` whose returned `error` is inspected (a throw is a bonus). A file
 * that no longer exists is treated as already cleaned (idempotent success so
 * previously-leaked orphans get resolved on a re-run). Real errors are retried
 * a limited number of times, then reported — never swallowed silently.
 */
async function removeStorageFiles(sb, paths, retries = 2) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  const removed = [];
  const failed = [];
  for (const path of unique) {
    let ok = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const { error } = await sb.storage.from('products').remove([path]);
        if (!error) { ok = true; break; }
        if (isStorageObjectNotFound(error)) { ok = true; break; }
      } catch (e) {
        // transient failure — a limited retry happens below
      }
      if (attempt < retries) await sleep(250 * (attempt + 1));
    }
    if (ok) removed.push(path);
    else failed.push(path);
  }
  return { removed, failed };
}

async function cleanupUnreferencedProductImages(sb, candidatePaths) {
  const candidates = [...new Set((candidatePaths || []).map(sanitizeStoragePath).filter(Boolean))];
  if (!candidates.length) return { removed: [], failed: [], shared: [] };

  const referenced = await storagePathsUsedByOtherProducts(sb, []);
  const shared = candidates.filter((path) => referenced.has(path));
  const unreferenced = candidates.filter((path) => !referenced.has(path));
  const result = await removeStorageFiles(sb, unreferenced);
  return { ...result, shared };
}

module.exports = {
  env,
  getSupabaseUrl,
  supabaseAdmin,
  json,
  safeLogError,
  applyCors,
  handleOptions,
  readBody,
  clientIp,
  rateLimit,
  resetRateLimit,
  rateLimitShared,
  rateLimitSharedStrict,
  rateLimitPeekShared,
  resetRateLimitShared,
  tooMany,
  signSession,
  verifySession,
  readBearer,
  readSession,
  parseCookies,
  appendSetCookie,
  setSessionCookie,
  setCsrfCookie,
  clearSessionCookie,
  clearCsrfCookie,
  newCsrfToken,
  requestOriginAllowed,
  enforceMutationOrigin,
  SESSION_TTL_MS,
  SESSION_COOKIE,
  CSRF_COOKIE,
  can,
  requirePerm,
  hashPassword,
  verifyPassword,
  bumpSessionVersion,
  updateUserRow,
  trackToken,
  verifyTrackToken,
  trackingOrderIssuedAt,
  trackingUrlFor,
  PUBLIC_BASE_URL,
  validateOrderPayload,
  validateOrderEditPayload,
  cairoDateString,
  isHttpsUrl,
  MAX_PRODUCT_IMAGES,
  validateProductPayload,
  validateCouponPayload,
  // bundles
  normalizeBundleItems,
  bundleIsRedeemable,
  normalizeBundleRow,
  validateBundlePayload,
  computeBundlePricing,
  couponDiscountValue,
  couponMinOrderAmount,
  couponMaxDiscount,
  computeCouponDiscount,
  couponIsRedeemable,
  validateUserPayload,
  ORDER_STATUSES,
  EGYPT_GOVERNORATES,
  getShippingCost,
  FREE_SHIPPING_THRESHOLD,
  CONFIRMATION_DEPOSIT,
  ADVANCE_PAYMENT_NUMBER,
  advancePaymentSplit,
  generateOrderId,
  parseOrderRow,
  maskOrderForLimitedAccess,
  sendTelegramNotification,
  buildOrderTelegramMessage,
  orderBundleSummary,
  buildWhatsAppPrefillMessage,
  buildOrderStatusMessage,
  buildOrderFeedbackMessage,
  buildOrderFeedbackActions,
  shouldNotifyStatusChange,
  buildOrderEditMessage,
  buildOrderTelegramActions,
  whatsAppDeepLink,
  waNumber,
  whatsAppConfirmLink,
  buildPendingOrderMessage,
  buildPendingOrderActions,
  sendPendingOrderAlert,
  detectImageType,
  sanitizeStoragePath,
  REVIEW_PHOTO_BUCKET,
  REVIEW_PHOTO_PREFIX,
  REVIEW_PHOTO_MAX_BYTES,
  REVIEW_PHOTO_BODY_MAX,
  REVIEW_PHOTO_MIME_EXT,
  reviewPhotosEnabled,
  resetReviewPhotoSupportCache,
  newReviewPhotoPath,
  uploadReviewPhoto,
  removeReviewPhoto,
  reviewPhotoPublicUrl,
  isMissingColumnError,
  filePathFromPublicUrl,
  pathsFromProductImageFields,
  storagePathsUsedByOtherProducts,
  removeStorageFiles,
  cleanupUnreferencedProductImages,
  EMAIL_RE,
  EGYPT_PHONE_RE,
  COUPON_CODE_RE,
  ADMIN_LIST_MAX_PAGE_SIZE,
  parseListPagination,
  paginationMeta,
};
