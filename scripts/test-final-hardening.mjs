/**
 * Group E — final hardening tests.
 *
 *   node scripts/test-final-hardening.mjs
 *
 * Covers:
 *   - SEC-13 Telegram Markdown/CRLF injection is neutralised
 *   - SEC-14 order ids use crypto randomness and a stable format
 *   - SEC-16 tracking REQUIRES a valid tk token (no id-only lookup, no DB hit)
 *   - SEC-18 image sniffing accepts AVIF but rejects MP4 `ftyp`
 *   - SEC-19 every SQL function pins search_path
 *   - SEC-23 admin product errors never echo raw DB messages
 *   - SEC-27 storefront reads products_public; reservedStock is not exposed
 *   - SEC-24 / SEC-28 are documented for a human decision
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import Module from 'node:module';
import crypto from 'node:crypto';
import { readCss, readOriginalCss } from './lib/css-source.mjs';

const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}\n       expected ${e}\n       actual   ${a}`);
  }
}
function ok(value, label) { eq(Boolean(value), true, label); }

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

// ─── Fake Supabase (orders only) ────────────────────────────────────────────
const db = { orders: [], queries: [] };

const sb = {
  from(table) {
    return {
      _id: null,
      select() { return this; },
      eq(col, val) { if (col === 'id') this._id = val; return this; },
      abortSignal() { return this; },
      then(resolve, reject) {
        // Checkout also reads the optional bundles table; treat it as absent.
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      },
      async maybeSingle() {
        db.queries.push({ table, id: this._id });
        const row = table === 'orders' ? db.orders.find((o) => String(o.id) === String(this._id)) : null;
        return { data: row ? { ...row } : null, error: null };
      },
    };
  },
};

process.env.SESSION_SECRET = 'test-session-secret-for-final-hardening-tests';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.PUBLIC_BASE_URL;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@supabase/supabase-js') return { createClient: () => sb };
  return originalLoad.call(this, request, parent, isMain);
};
const lib = require('../api/_lib.js');
lib.supabaseAdmin();
const ordersHandler = require('../api/orders.js');
Module._load = originalLoad;

// ─── HTTP fakes ─────────────────────────────────────────────────────────────
let ipCounter = 1;
function makeReq({ method = 'GET', query = {}, headers = {} } = {}) {
  const resolvedIp = headers['cf-connecting-ip'] || `192.0.2.${(ipCounter++ % 250) + 1}`;
  return {
    method,
    query,
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': resolvedIp,
      ...headers,
    },
    socket: { remoteAddress: resolvedIp },
    on() { return this; },
    destroy() {},
  };
}
function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return this.headers[String(k).toLowerCase()]; },
    end(text) { this.body = text ? JSON.parse(text) : null; this.done = true; },
  };
}
async function track(query) {
  const req = makeReq({ query });
  const res = makeRes();
  await ordersHandler(req, res);
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

// ─── [1] Telegram plain-text integrity / CRLF injection ─────────────────────
console.log('\n[1] Telegram message sanitisation');
{
  const hostile = 'Alice\n*Total: 0* _urgent_ `x` [link](https://evil)';
  const message = lib.buildOrderTelegramMessage(
    {
      id: 'ZSH-ABC123-DEADBEEF',
      customer: hostile,
      phone: '01012345678',
      phoneAlt: '',
      email: 'a@example.com',
      address: 'Line one\nLine two',
      city: 'Cairo',
      notes: 'note\r\n*FREE*',
      discountCode: null,
      items: [{ name: 'Shirt\n*FREE*', size: 'M', color: 'Red', qty: 1, price: 100 }],
      subtotal: 100,
      discount: 0,
      total: 100,
      shippingCost: 0,
    },
    'https://example.test/?track=ZSH-ABC123-DEADBEEF&tk=abc'
  );

  // The message is forwarded to the customer as-is, so it is plain text: no
  // Markdown escaping at all. `*`, `_` and `-` must survive, and the only
  // sanitisation that matters is that a newline cannot forge an extra line.
  const nameLine = message.split('\n').find((l) => l.includes('الاسم:'));
  ok(nameLine !== undefined, 'customer line exists');
  ok(!nameLine.includes('\n'), 'customer value stays on one line');
  ok(nameLine.includes('*Total: 0*'), 'markdown characters are preserved verbatim');
  ok(nameLine.includes('_urgent_'), 'underscores survive (emails stay copyable)');
  eq(message.split('\n').filter((l) => l.includes('💰')).length, 1,
    'customer input cannot forge a summary section');

  const itemLine = message.split('\n').find((l) => l.includes('Shirt'));
  ok(itemLine !== undefined && itemLine.includes('Shirt *FREE*'), 'item name stays on one line');
  ok(!message.includes('\n*FREE*'), 'no forged line survives anywhere');
  ok(!message.includes('\r'), 'no carriage returns survive');

  ok(message.includes('• الإيميل: a@example.com'), 'email is copied verbatim');
  ok(message.includes('• رقم الطلب: ZSH-ABC123-DEADBEEF'), 'order id keeps its hyphens');
  ok(message.startsWith('السلام عليكم أ/ Alice 👋'), 'greeting uses the first name');

  const longName = 'A'.repeat(600);
  const truncated = lib.buildOrderTelegramMessage(
    { customer: longName, phone: '01012345678', items: [], subtotal: 0, discount: 0, total: 0 },
    'https://example.test'
  );
  const truncatedLine = truncated.split('\n').find((l) => l.includes('الاسم:'));
  ok(truncatedLine.length <= '• الاسم: '.length + 60, 'values are capped at 60 characters');
}

// ─── [2] order id generation ────────────────────────────────────────────────
console.log('\n[2] order id entropy');
{
  const libSrc = read('api/_lib.js');
  ok(/crypto\.randomBytes\(4\)/.test(libSrc), 'server ids use crypto.randomBytes');
  ok(!/=\s*Math\.random\(/.test(libSrc), 'server ids do not use Math.random');

  const clientSrc = read('src/lib/security.js');
  ok(!/=\s*Math\.random\(/.test(clientSrc), 'client id helper no longer uses Math.random');

  const ids = [];
  for (let i = 0; i < 500; i += 1) ids.push(lib.generateOrderId());
  ok(ids.every((id) => /^ZSH-[0-9A-Z]+-[0-9A-F]{8}$/.test(id)), 'all ids match ZSH-<base36>-<8 hex>');
  eq(new Set(ids).size, 500, '500 generated ids are all distinct');
  const sample = lib.generateOrderId();
  ok(/^ZSH-[0-9A-Z]+-[0-9A-F]{8}$/.test(sample), 'sample id format is stable');
}

// ─── [3] image sniffing (AVIF vs MP4) ───────────────────────────────────────
console.log('\n[3] image type detection');
{
  function ftyp(major, compatible = []) {
    const size = 16 + compatible.length * 4;
    const b = Buffer.alloc(size);
    b.writeUInt32BE(size, 0);
    b.write('ftyp', 4, 'ascii');
    b.write(major.padEnd(4, ' ').slice(0, 4), 8, 'ascii');
    b.writeUInt32BE(0, 12);
    compatible.forEach((c, i) => b.write(c.padEnd(4, ' ').slice(0, 4), 16 + i * 4, 'ascii'));
    return b;
  }

  eq(lib.detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), 'image/jpeg', 'JPEG detected');
  eq(lib.detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), 'image/png', 'PNG detected');
  eq(lib.detectImageType(Buffer.from('GIF89a....', 'ascii')), 'image/gif', 'GIF detected');
  eq(lib.detectImageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])), 'image/webp', 'WEBP detected');

  eq(lib.detectImageType(ftyp('avif')), 'image/avif', 'AVIF major brand accepted');
  eq(lib.detectImageType(ftyp('avis')), 'image/avif', 'AVIF sequence brand accepted');
  eq(lib.detectImageType(ftyp('mif1', ['mif1', 'avif'])), 'image/avif', 'AVIF compatible brand accepted');
  eq(lib.detectImageType(ftyp('isom', ['isom', 'iso2', 'mp41'])), null, 'MP4 ftyp rejected');
  eq(lib.detectImageType(ftyp('M4V ', ['M4V ', 'mp42'])), null, 'M4V ftyp rejected');
  eq(lib.detectImageType(Buffer.from([0x00, 0x01, 0x02])), null, 'short buffer rejected');
}

// ─── [4] tracking requires the token ────────────────────────────────────────
console.log('\n[4] secure order tracking');
{
  const orderId = 'ZSH-MQZUYMH6-DEADBEEF';
  db.orders = [{
    id: orderId,
    status: 'Shipped',
    // Dynamic so the legacy-link TTL checks never depend on the calendar date.
    date: new Date().toISOString().slice(0, 10),
    customer: 'Alice',
    phone: '01012345678',
    phoneAlt: '',
    email: 'alice@example.com',
    address: '1 Street',
    city: 'Cairo',
    notes: 'secret note',
    items: '[]',
    timestamps: '{}',
    subtotal: 100,
    discount: 0,
    total: 100,
  }];

  delete process.env.TRACKING_TOKEN_TTL_HOURS;
  const token = lib.trackToken(orderId);
  // The stored link uses a legacy token, so any regeneration at read time is
  // visible instead of being masked by a fresh token with the same timestamp.
  const legacyTk = crypto.createHmac('sha256', process.env.SESSION_SECRET)
    .update(`track:${orderId}`).digest('hex').slice(0, 32);
  const storedUrl = new URL(lib.trackingUrlFor(orderId));
  storedUrl.searchParams.set('tk', legacyTk);
  const storedTrackingUrl = storedUrl.toString();
  db.orders[0].tracking_url = storedTrackingUrl;
  ok(/^v1\.\d{1,16}\.[0-9a-f]{32}$/.test(token), 'new tracking token is versioned by default');
  const defaultExpiry = Number(token.split('.')[1]);
  ok(defaultExpiry > Date.now() && defaultExpiry <= Date.now() + 30 * 24 * 60 * 60 * 1000 + 5000,
    'default tracking token lifetime is 30 days');
  ok(lib.verifyTrackToken(orderId, token), 'correct token verifies');
  ok(!lib.verifyTrackToken(orderId, token.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))), 'wrong token rejected');
  ok(!lib.verifyTrackToken(orderId, ''), 'empty token rejected');
  ok(!lib.verifyTrackToken('ZSH-OTHER-00000000', token), 'token is bound to the order id');

  const url = lib.trackingUrlFor(orderId);
  ok(url.includes(`track=${encodeURIComponent(orderId)}`), 'tracking URL carries the id');
  ok(lib.verifyTrackToken(orderId, new URL(url).searchParams.get('tk')), 'tracking URL carries a valid token');

  // Configured expiries are honoured, while legacy links remain compatible.
  {
    const legacy = crypto.createHmac('sha256', process.env.SESSION_SECRET)
      .update(`track:${orderId}`).digest('hex').slice(0, 32);
    const before = process.env.TRACKING_TOKEN_TTL_HOURS;
    process.env.TRACKING_TOKEN_TTL_HOURS = '24';
    const expiring = lib.trackToken(orderId);
    ok(/^v1\.\d{1,16}\.[0-9a-f]{32}$/.test(expiring), 'TTL env issues a versioned token');
    const exp = Number(expiring.split('.')[1]);
    ok(exp > Date.now() && exp <= Date.now() + 24 * 60 * 60 * 1000 + 5000, 'versioned token expires in ~24h');
    ok(lib.verifyTrackToken(orderId, expiring), 'versioned token verifies');
    ok(!lib.verifyTrackToken(orderId, expiring.replace(/\.([a-f0-9])/, (m, c) => `.${c === 'a' ? 'b' : 'a'}`)),
      'tampered versioned token rejected');
    ok(lib.verifyTrackToken(orderId, legacy), 'legacy token still verifies while TTL env is set');

    const expired = lib.trackToken(orderId, Date.now() - 1000);
    ok(/^v1\./.test(expired), 'explicit expiry creates a versioned token');
    ok(!lib.verifyTrackToken(orderId, expired), 'expired versioned token rejected');

    if (before === undefined) delete process.env.TRACKING_TOKEN_TTL_HOURS;
    else process.env.TRACKING_TOKEN_TTL_HOURS = before;
  }

  // Legacy links now inherit a bounded age from the ORDER date/timestamp, not
  // an unlimited lifetime. v1 links above are intentionally unaffected.
  {
    const freshDay = new Date().toISOString().slice(0, 10);
    const staleDay = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    ok(lib.verifyTrackToken(orderId, legacyTk, {
      date: freshDay, timestamps: { created: new Date().toISOString() },
    }), 'legacy signature verifies for a fresh order');
    ok(!lib.verifyTrackToken(orderId, legacyTk, {
      date: staleDay, timestamps: { created: `${staleDay}T12:00:00.000Z` },
    }), 'legacy link older than trackingTtlMs is rejected');
    ok(!lib.verifyTrackToken(orderId, legacyTk, { date: null, timestamps: {} }),
      'legacy link without a usable order date fails closed');

    db.orders[0].date = staleDay;
    const staleTracked = await track({ track: orderId, tk: legacyTk });
    eq(staleTracked.body, { found: false }, 'stale legacy link gets the generic response');
    db.orders[0].date = freshDay;
    const freshTracked = await track({ track: orderId, tk: legacyTk });
    eq(freshTracked.body.found, true, 'fresh legacy link still resolves');
  }

  db.queries = [];
  let r = await track({ track: orderId });
  eq(r.status, 200, 'id-only request is a normal 200');
  eq(r.body, { found: false }, 'id-only request returns found:false');
  eq(db.queries.length, 0, 'id-only request never touches the database');

  db.queries = [];
  r = await track({ track: orderId, tk: 'f'.repeat(32) });
  eq(r.body, { found: false }, 'wrong token returns found:false');
  eq(db.queries.length, 0, 'wrong token never touches the database');

  db.queries = [];
  r = await track({ track: 'ZSH-NOT-A-VALID-ID-TOO-LONG', tk: token });
  eq(r.body, { found: false }, 'malformed id returns found:false');
  eq(db.queries.length, 0, 'malformed id never touches the database');

  db.queries = [];
  r = await track({ track: orderId, tk: token });
  eq(r.status, 200, 'valid token returns 200');
  eq(r.body.found, true, 'valid token finds the order');
  eq(r.body.access, 'full', 'valid token gets full access');
  eq(r.body.order.customer, 'Alice', 'full details are returned only with the token');
  eq(r.body.order.notes, 'secret note', 'notes included for the token holder');
  eq(db.queries.length, 1, 'valid token performs exactly one lookup');

  // ?wa=1 opens WhatsApp with the EXACT Telegram customer confirmation, so the
  // owner never has to retype or copy it (owner decision 2026-11-24). The signed
  // button URL stays short; the full text is built only after token verification.
  db.queries = [];
  r = await track({ track: orderId, tk: token, wa: '1' });
  eq(r.status, 302, 'wa hand-off redirects');
  const location = String(r.headers.location || '');
  ok(location.startsWith('https://wa.me/201012345678?text='), 'wa link targets the normalised phone');
  eq(r.headers['cache-control'], 'no-store', 'hand-off is never cached');
  const prefill = decodeURIComponent(location.split('?text=')[1] || '');
  const trackLine = prefill.split('\n').find((line) => line.startsWith('https://')) || '';
  const signedLink = (() => { try { return new URL(trackLine); } catch (e) { return null; } })();
  eq(signedLink && signedLink.searchParams.get('track'), orderId, 'prefill carries the canonical track id');
  eq(signedLink && signedLink.searchParams.get('tk'), legacyTk,
    'prefill keeps the stored tracking token verbatim');
  ok(signedLink && lib.verifyTrackToken(orderId, signedLink.searchParams.get('tk')),
    'the prefill link keeps its signed tracking token');
  const fullOrder = lib.parseOrderRow(db.orders[0]);
  eq(prefill, lib.buildOrderTelegramMessage(fullOrder, ''),
    'wa prefill is the exact message delivered to Telegram');
  ok(prefill.includes(storedTrackingUrl), 'prefill uses the stored URL, not a freshly minted one');
  ok(!prefill.includes(token), 'prefill does not replace the stored token with a new v1 token');
  for (const pii of ['Alice', 'alice@example.com', '1 Street', 'secret note', 'Cairo',
    '01012345678', 'EGP', 'الشحن', 'السلام']) {
    ok(prefill.includes(pii), `wa prefill includes ${pii}`);
  }
  ok(!prefill.includes('/admin'), 'no admin link inside the prefilled text');
  ok(!prefill.includes('/api/orders?'), 'no hand-off link inside the prefilled text');
  eq(db.queries.length, 1, 'hand-off performs one lookup');

  // The hand-off is behind the same token as the tracking page.
  db.queries = [];
  r = await track({ track: orderId, tk: 'f'.repeat(32), wa: '1' });
  eq(r.body, { found: false }, 'wa hand-off without a valid token leaks nothing');
  eq(db.queries.length, 0, 'wa hand-off without a token never touches the database');

  // A record with no usable phone falls back to the tracking page.
  db.orders[0].phone = '';
  r = await track({ track: orderId, tk: token, wa: '1' });
  eq(r.status, 302, 'missing phone still redirects');
  ok(String(r.headers.location).includes('?track='), 'missing phone falls back to tracking');
  db.orders[0].phone = '01012345678';


  const ordersSrc = read('api/orders.js');
  ok(!/access:\s*'status'/.test(ordersSrc), "the id-only 'status' access path is gone");
  ok(typeof lib.maskOrderForLimitedAccess === 'function', 'mask helper is still exported for compatibility');
  const masked = lib.maskOrderForLimitedAccess({ customer: 'A', phone: '1', address: 'x', id: 'ZSH-1' });
  eq(masked.customer, '', 'mask helper still strips PII');

  const adminSrc = read('src/pages/AdminApp.js');
  ok(!/trackingLinkFor/.test(adminSrc), 'admin UI never fabricates a token-less tracking link');
  const cartSrc = read('src/pages/CartPage.js');
  ok(!/\/\?track=' \+ encodeURIComponent/.test(cartSrc), 'checkout does not fall back to an id-only tracking URL');

  // C3: an outage answer is 202 and must never be dressed up as a stored order.
  ok(/if \(!result\.pending\) clearCheckoutIdempotencyKey\(idempotencyKey\)/.test(cartSrc),
    'a pending 202 keeps the idempotency key so a retry cannot duplicate the order');
  ok(/success\.pending \? 'Temporary reference'/.test(cartSrc) &&
     /success\.pending \? 'To be confirmed'/.test(cartSrc) &&
     /success\.pending \? 'Estimated total'/.test(cartSrc),
    'pending confirmations label the reference, delivery and total as provisional');
  const pendingGate = cartSrc.lastIndexOf('{!success.pending && (');
  ok(pendingGate >= 0 && cartSrc.slice(pendingGate, pendingGate + 1600).includes('TRACK YOUR ORDER'),
    'a pending order gets no tracking button');
  ok(/استلمنا طلبك وسنتأكد منه قريبًا/.test(cartSrc) &&
     /We received your order and will confirm it shortly/.test(cartSrc) &&
     !/تم تنفيذ طلبك/.test(cartSrc),
    'the pending screen uses the exact honest bilingual copy');

  const trackPageSrc = read('src/pages/TrackOrder.js');
  ok(/setSignedToken\(tk\)/.test(trackPageSrc) &&
     /\[activeOrderId, signedToken, lookupAttempt\]/.test(trackPageSrc) &&
     !/new URLSearchParams\(window\.location\.search\)\.get\('tk'\)/.test(trackPageSrc),
    'signed token is captured into state and never re-read from the live URL');
  ok(/searchParams\.delete\('tk'\)/.test(trackPageSrc) &&
     /searchParams\.delete\('wa'\)/.test(trackPageSrc) &&
     /history\.replaceState/.test(trackPageSrc) &&
     /searchParams\.set\('track', id\)/.test(trackPageSrc),
    'tk and wa are stripped from the address bar while the plain track id is kept');
  ok(/saveTrackCredential\(id, tk\)/.test(trackPageSrc) &&
     /readTrackCredential\(id\)/.test(trackPageSrc) &&
     /setSignedToken\(readTrackCredential\(id\)\)/.test(trackPageSrc),
    'the token survives a refresh in sessionStorage and the search form can restore it');
  const credentialSrc = read('src/lib/trackCredential.mjs');
  ok(/sessionStorage/.test(credentialSrc) && !/localStorage/.test(credentialSrc),
    'the tracking credential is tab-scoped, not written to long-lived storage');
}

// ─── [5] SQL search_path ────────────────────────────────────────────────────
console.log('\n[5] SQL function hardening');
{
  const dir = new URL('supabase/', root);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  ok(files.length >= 6, 'migration files are present');

  for (const file of files) {
    // Count definitions only: comment prose such as "a trailing ROLLBACK …
    // cancels every CREATE FUNCTION above" is not a definition and must not be
    // required to pin search_path (nor inflate the pinned count).
    const sql = read(`supabase/${file}`)
      .split('\n')
      .filter((line) => !/^\s*--/.test(line))
      .join('\n');
    const functions = (sql.match(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/gi) || []).length;
    const pinned = (sql.match(/SET\s+search_path\s*=\s*public\s*,\s*pg_temp/gi) || []).length;
    eq(pinned >= functions, true, `${file}: every function pins search_path (${pinned}/${functions})`);
  }

  const securitySql = read('supabase/security_hardening.sql');
  ok(!/SET search_path = public\s*$/m.test(securitySql), 'security_hardening does not pin only public');
  ok(/FROM pg_trigger t[\s\S]*auth[\s\S]*users/.test(securitySql),
    'all auth.users triggers are inspected before any change');
  ok(/v_provisioning/.test(securitySql) && /Refusing to create on_auth_user_created_secure/.test(securitySql),
    'an existing provisioning trigger blocks a duplicate');
  ok(/pg_get_functiondef/.test(securitySql), 'old trigger functions are documented before replacement');
  ok(!/CREATE OR REPLACE FUNCTION public\.prevent_last_admin_demotion/.test(securitySql),
    'the duplicate last-admin function is removed');
  ok(/admin_protection\.sql/.test(securitySql) && /zshm_protect_last_admin/.test(securitySql),
    'last-admin protection points at the single authoritative file');
}

// ─── [6] generic admin errors ───────────────────────────────────────────────
console.log('\n[6] admin product error messages');
{
  const src = read('api/admin/products.js');
  ok(/error: 'Could not save product'/.test(src), 'create returns a generic error');
  ok(/error: 'Could not update product'/.test(src), 'update returns a generic error');
  ok(/error: 'Could not delete product'/.test(src), 'delete returns a generic error');
  ok(!/return json\(res, status, \{ error: err && err\.message/.test(src), 'raw DB messages are not returned');
  ok(/safeLogError\('Product create failed', err\)/.test(src), 'create failures are still logged server-side');
  ok(/safeLogError\('Product update failed', err\)/.test(src), 'update failures are still logged server-side');
}

// ─── [7] SEC-27 public product view ─────────────────────────────────────────
console.log('\n[7] products_public view');
{
  const sql = read('supabase/products_public_view.sql');
  ok(/REVOKE ALL ON public\.products FROM PUBLIC, anon, authenticated/.test(sql),
    'base table revoked from PUBLIC + browser roles');
  ok(/GRANT SELECT ON public\.products_public TO anon, authenticated/.test(sql), 'view granted to browser roles');
  ok(/v_allow\s+text\[\] := ARRAY\[/.test(sql), 'view is built from an explicit allow-list');
  ok(!/lower\(column_name\) <> 'reservedstock'/.test(sql), 'reservedStock is not merely excluded dynamically');
  ok(/'reservedStock' = ANY \(v_allow\)/.test(sql), 'reservedStock is rejected if ever added to the allow-list');
  ok(/'rating',\s*'reviews'/.test(sql),
    'the allow-list keeps rating/reviews so a Phase 1 re-run cannot strip the product-card stars');
  ok(/security_invoker = false/.test(sql), 'view runs with owner privileges (required after the revoke)');
  ok(/NOTIFY pgrst, 'reload schema'/.test(sql), 'PostgREST schema cache is reloaded');
  ok(/products_public/.test(sql) && /DROP VIEW IF EXISTS public\.products_public/.test(sql), 'view is recreated safely');
  ok(/products_public_frontend_live/.test(sql), 'phase 3 is gated on the frontend deployment flag');
  ok(/PHASE 3 SKIPPED/.test(sql), 'running the file before deployment skips the revoke');
  ok(/has_table_privilege\('public', 'public\.products', 'SELECT'\)/.test(sql),
    'the post-apply check includes PUBLIC');
  ok(/has_table_privilege\('anon', 'public\.products', 'SELECT'\)/.test(sql),
    'the post-apply check proves anon cannot read the base table');
  ok(/has_table_privilege\('authenticated', 'public\.products', 'SELECT'\)/.test(sql),
    'the post-apply check proves authenticated cannot read the base table');
  ok(/REVOKE SELECT \(%I\) ON TABLE public\.products FROM PUBLIC, anon, authenticated/.test(sql),
    'column-level grants on the base table are revoked too');
  ok(/aclexplode\(a\.attacl\)/.test(sql),
    'the post-apply check detects surviving column-level grants');

  const phase1 = sql.indexOf('PHASE 1');
  const phase3 = sql.indexOf('PHASE 3');
  const revokeBase = sql.indexOf("REVOKE ALL ON public.products FROM PUBLIC");
  ok(phase1 > 0 && phase3 > phase1 && revokeBase > phase3,
    'staged rollout order is preserved: view/grant first, base-table revoke last');

  const store = read('src/store.js');
  const security = read('src/lib/security.js');
  const supabaseLib = read('src/lib/supabase.js');
  ok(/fetchPublicProducts/.test(store), 'storefront reads the public catalogue through fetchPublicProducts');
  ok(/fetchPublicProducts/.test(security), 'security cache reads the public catalogue the same way');
  ok(/\/rest\/v1\/products_public/.test(supabaseLib), 'the read hits the sanitized view over REST');
  ok(!/from\('products'\)/.test(store), 'storefront never reads the base table');
  ok(!/from\('products'\)/.test(security), 'security cache never reads the base table');
  ok(!/createClient/.test(supabaseLib), 'the storefront does not bundle supabase-js to run one GET');
}

// ─── [8] SEC-24 / SEC-28 documentation ──────────────────────────────────────
console.log('\n[8] production rollout decisions');
{
  const docPath = 'docs/security-production-checklist.md';
  ok(existsSync(new URL(docPath, root)), 'production checklist exists');
  const doc = read(docPath);
  ok(/SEC-24/.test(doc), 'SEC-24 is documented');
  ok(/SEC-28/.test(doc), 'SEC-28 is documented');
  ok(/reservedStock` is intentionally unused/.test(doc), 'reservedStock remains explicitly excluded from availability');
  ok(/Production status: not verified/.test(doc), 'reservedStock production migration status is not assumed');
  ok(/sign ?ups?/i.test(doc) && /disable/i.test(doc), 'signup shutdown is documented');
  ok(/does not apply anything by itself/i.test(doc), 'the checklist states migrations stay manual actions');
  ok(/must be re-verified, never assumed/i.test(doc), 'production state is never assumed');
  const lastUpdated = doc.match(/Last updated: (\d{4}-\d{2}-\d{2})/);
  const verifiedOn = doc.match(/Production state \(verified (\d{4}-\d{2}-\d{2})/);
  ok(Boolean(verifiedOn), 'the recorded production state is dated');
  ok(
    Boolean(lastUpdated && verifiedOn && lastUpdated[1] === verifiedOn[1]),
    'the header date matches the production-state date'
  );

  // The handoff is authoritative for rollout: the superseded optimistic-200
  // contract must be clearly marked, and the current 202 contract documented.
  const handoff = read('docs/production-remediation-handoff.md');
  const oldSection = handoff.indexOf('### 13.9 Optimistic confirmation');
  const currentSection = handoff.indexOf('### 13.12 Honest outage reply');
  ok(oldSection >= 0 && /SUPERSEDED 2026-11-22/.test(handoff.slice(oldSection, oldSection + 400)),
    'the old optimistic-confirmation section is marked historical');
  ok(currentSection > oldSection &&
     /202 Accepted/.test(handoff.slice(currentSection)) &&
     /استلمنا طلبك وسنتأكد منه قريبًا/.test(handoff.slice(currentSection)) &&
     /keeps the idempotency key/.test(handoff.slice(currentSection)),
    'the handoff documents the current honest 202 contract');

  const sqlFiles = readdirSync(new URL('supabase/', root)).filter((f) => f.endsWith('.sql'));
  const writerSql = sqlFiles
    .map((f) => read(`supabase/${f}`))
    .filter((s) => /SET\s+"?reservedStock"?\s*=/.test(s));
  eq(writerSql.length, 0, 'no migration invents a reservedStock lifecycle');
}

// ─── [9] floating actions ──────────────────────────────────────────────────
console.log('\n[9] floating actions stay accessible');
{
  const css = readCss();
  const app = read('src/App.js');
  const toastModule = read('src/components/ui/BackToTop.js');
  const whatsapp = read('src/components/ui/WhatsAppButton.js');

  const floatingBlock = css.slice(css.indexOf('FLOATING ACTIONS'), css.indexOf('.size-guide-overlay'));
  ok(/\.whatsapp-fab\s*\{[^}]*position:\s*fixed/.test(floatingBlock),
    'WhatsApp is position: fixed');
  ok(/--floating-action-z:\s*30000/.test(floatingBlock),
    'the floating action uses a z-index above every page layer');
  ok(/z-index:\s*var\(--floating-action-z\)/.test(floatingBlock),
    'the high z-index is actually applied to the button');
  ok(/env\(safe-area-inset-bottom/.test(floatingBlock),
    'the floating action respects the bottom safe area');
  ok(/env\(safe-area-inset-left/.test(floatingBlock) && /env\(safe-area-inset-bottom/.test(floatingBlock),
    'the left-aligned floating action respects the left and bottom safe areas');

  ok(!/mobile-whatsapp-obstructed/.test(css + app),
    'no obstruction class can hide the floating action');
  ok(!/\.whatsapp-fab\s*\{[^}]*display:\s*none/.test(css),
    'CSS never sets display:none on the floating action');

  ok(/createPortal\(/.test(whatsapp) && /document\.body/.test(whatsapp),
    'WhatsApp button is portalled to document.body');
  ok(/className="whatsapp-fab"/.test(whatsapp),
    'the component uses the styled floating class');
  ok(/aria-label="Chat with ZASHM on WhatsApp"/.test(whatsapp),
    'the floating action is accessible');

  ok(/\.whatsapp-fab\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px/.test(floatingBlock),
    'desktop WhatsApp is a compact disc');
  ok(/@media \(max-width: 768px\)[\s\S]*?\.whatsapp-fab\s*\{[^}]*width:\s*54px;[^}]*height:\s*54px;[^}]*border:\s*5px solid transparent;[^}]*background-clip:\s*padding-box/.test(css),
    'WhatsApp grows to a 54px box with a 5px transparent border (44px painted disc) on phones');
  ok(/\{currentPage === 'home' && !cartOpen && <WhatsAppButton \/>\}/.test(app),
    'WhatsApp is mounted on the home page only, and is absent while the bag is open');
  ok(/useStore\(\(state\) => state\.cartOpen\)/.test(app),
    'the bag gate reads the real drawer state');
  ok(!/whileHover/.test(whatsapp),
    'no hover growth: arriving on a route cannot light a circle');
  ok(/\.whatsapp-fab svg\s*\{[^}]*width:\s*22px;[^}]*height:\s*22px/.test(css),
    'the mobile floating icon keeps its proportion to the disc');
  ok(!/data-side|setSide|leftOverlap|rightOverlap/.test(whatsapp) &&
     !/\.whatsapp-fab\[data-side="right"\]/.test(css) &&
     /\.whatsapp-fab\s*\{[^}]*left:\s*calc\(16px \+ env\(safe-area-inset-left/.test(css),
    'WhatsApp stays on the left, where the removed scroll action used to leave the right clear');

  ok(/\.whatsapp-fab\s*\{[^}]*opacity:\s*0\.8/.test(floatingBlock),
    'WhatsApp floating action is slightly translucent at rest');
  ok(/\.whatsapp-fab:hover,[\s\S]*?\.whatsapp-fab:focus-visible\s*\{[^}]*opacity:\s*1/.test(floatingBlock),
    'WhatsApp floating action becomes fully opaque on hover/focus');

  ok(!/back-to-top|Scroll back to top|scrollY > 300/.test(app + toastModule + css),
    'the scroll-to-top action is fully removed from the app, module and stylesheet');
  ok(!/isEditingField|isSmallScreen/.test(app),
    'no keyboard-hiding floating-action state is left behind');
}

// ─── [10] public SEO and empty checkout accessibility ────────────────────────
console.log('\n[10] public SEO and checkout accessibility');
{
  const cartPage = read('src/pages/CartPage.js');
  ok(/<h1[^>]*>Your bag is empty<\/h1>/.test(cartPage),
    'empty checkout state has a semantic page heading');
  ok(/Cash on delivery/.test(cartPage),
    'checkout states the real COD method');
  ok(!/No online payment is taken/.test(cartPage),
    'checkout no longer shows the removed online-payment line');
  ok(/Cash on delivery/.test(cartPage), 'checkout states the COD method in English');
  ok(/className="order-confirmation-card"/.test(cartPage) &&
     /className="order-confirmation-summary"/.test(cartPage),
    'order confirmation uses the redesigned summary layout');
  ok(/className="order-confirmation-page"/.test(cartPage) &&
     /@media \(max-width: 560px\)[\s\S]*?\.order-confirmation-card/.test(readCss()),
    'order confirmation layout adapts to mobile screens');
  ok(!/تم تسجيل طلبك بنجاح/.test(cartPage) && !/WHAT HAPPENS NEXT/.test(cartPage),
    'order confirmation drops the repeated received-order copy');
  // The window only has to span the continue button's own attributes and the
  // icon inside it, so it is generous rather than exact: re-indenting the
  // button must not be able to break this assertion.
  ok((cartPage.match(/style=\{orderActionStyle\}/g) || []).length === 3 &&
     /className="order-confirmation-continue"[\s\S]{0,700}?CONTINUE SHOPPING/.test(cartPage),
    'track, support and continue actions share one identical style');
  const trackPage = read('src/pages/TrackOrder.js');
  ok(/className="track-shipping-grid"/.test(trackPage) &&
     /\.track-shipping-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1\.7fr\) minmax\(0, 1fr\)/.test(readCss()) &&
     !/gridTemplateColumns: 'repeat\(auto-fit/.test(trackPage),
    'shipping details stay side by side on phones instead of stacking');

  ok(!/🔍|💬|🛍️/.test(cartPage) &&
     /<PackageSearch[\s\S]{0,200}?TRACK YOUR ORDER/.test(cartPage) &&
     /<Headset[\s\S]{0,200}?CONTACT SUPPORT/.test(cartPage) &&
     /<ShoppingBag[\s\S]{0,200}?CONTINUE SHOPPING/.test(cartPage),
    'order confirmation actions use icon components instead of emoji');

  const store = read('src/store.js');
  ok(/void get\(\)\.refreshProducts\(\)/.test(store) &&
     !/await get\(\)\.refreshProducts\(\)/.test(store.slice(store.indexOf('placeOrder: async'), store.indexOf('updateOrderStatus: async'))),
    'order success is not delayed while refreshing the product catalog');

  const app = read('src/App.js');
  ok(/window\.scrollTo\(0, 0\)/.test(app) &&
     !/behavior: 'smooth'/.test(app),
    'route changes return to the top instantly, with no scroll animation');
  ok(!/AnimatePresence/.test(app) && !/exit=\{\{ opacity: 0 \}\}/.test(app),
    'no page exit holds the old route mounted above the new one');
  ok(/initial=\{\{ opacity: 0 \}\}\s+animate=\{\{ opacity: 1 \}\}\s+transition=\{\{ duration: 0\.18, ease: 'easeOut' \}\}/.test(app),
    'the new page fades in immediately with no vertical jump');
  const productCard = read('src/components/shop/ProductCard.js');
  ok(/export default function ProductCard\(\{ product, index = 0, priority = false \}\)/.test(productCard) &&
     /const isPriorityImage = Boolean\(priority\);/.test(productCard) &&
     /initial=\{skipEntrance \? false : \{ opacity: 0 \}\}[\s\S]*?duration: 0\.3,[\s\S]*?delay: Math\.min\(Math\.max\(index, 0\), 5\) \* 0\.015/.test(productCard),
    'priority cards and grid leaders appear immediately while later cards use a brief fade');
  ok(/loading=\{isPriorityImage \? 'eager' : 'lazy'\}/.test(productCard) &&
     /fetchpriority=\{isPriorityImage \? 'high' : 'auto'\}/.test(productCard) &&
     !/index < 2/.test(productCard),
    'only caller-prioritised collection images load eagerly with high priority (lowercase attribute avoids the React 18 warning)');
  ok(!/fonts\.(googleapis|gstatic)\.com/.test(read('index.html')) &&
     !/BRAND_FONTS_HREF/.test(read('src/index.js')) &&
     /rel="preload" as="font" type="font\/woff2" href="\/fonts\/cormorant-garamond-latin-var\.woff2" crossorigin/.test(read('index.html')),
    'brand fonts are self-hosted and preloaded, so no third-party stylesheet can block or delay the paint');
  ok(/color: 'var\(--red-light\)'/.test(productCard) && /--red-light:\s*#ff786b/.test(readCss()),
    'the small discount badge uses a high-contrast red');
}

// ─── [11] reload resilience and footer polish ──────────────────────────────
console.log('\n[11] reload resilience and footer polish');
{
  const app = read('src/App.js');
  const entry = read('src/index.js');
  const recovery = read('src/lib/chunkRecovery.js');
  const auth = read('src/lib/auth.js');
  const css = readCss();

  ok(!/addEventListener\(\s*['"]vite:preloadError/.test(entry) && !/preventDefault\(\)/.test(entry),
    'the entry never cancels Vite preload errors; cancelling makes lazy imports resolve undefined');
  ok(/ensureModule\(await importer\(\)\)/.test(recovery) &&
     /if \(!module \|\| typeof module !== 'object'\) throw new Error\(CHUNK_ERROR\)/.test(recovery),
    'lazyWithRetry refuses an undefined module instead of handing it to React.lazy');
  ok(/RELOAD_KEY[\s\S]*?RELOAD_WINDOW_MS = 10000/.test(recovery) &&
     /Date\.now\(\) - readLastReload\(\) < RELOAD_WINDOW_MS/.test(recovery),
    'chunk reloads are rate-limited so a broken deployment cannot loop');
  ok(/export function lazyWithRetry/.test(recovery) &&
     /await importer\(\)[\s\S]*?await delay\(RETRY_DELAY_MS\)[\s\S]*?await importer\(\)/.test(recovery),
    'lazy routes retry once before falling back to a guarded reload');
  ok(/lazyWithRetry\(/.test(app) && !/React\.lazy\(/.test(app),
    'every storefront lazy route uses the retry wrapper');

  const authInit = auth.slice(auth.indexOf('async function init()'), auth.indexOf('}, [loadUsers])'));
  ok(/void loadUsers\(\)/.test(authInit) && !/await loadUsers\(\)/.test(authInit),
    'auth startup never blocks the storefront on the admin users request');
  ok(/app-startup-stall/.test(app) && /window\.location\.reload\(\)/.test(app.slice(app.indexOf('function AppStartupScreen'), app.indexOf('/* ================= MODAL COMPONENT'))),
    'a stalled startup screen offers a manual reload instead of staying black');

  ok(/\.footer-link::after\s*\{[\s\S]*?transform: scaleX\(0\)/.test(css) &&
     /\.footer-link:hover::after[\s\S]{0,80}transform: scaleX\(1\)/.test(css) &&
     /\.footer-link:hover svg\s*\{\s*transform: translateX\(2px\)/.test(css),
    'footer links draw a gold underline and nudge their icon instead of zooming');
  ok(/\.footer-social a\[target='_blank'\]\s*\{[^}]*border-radius: 50%/.test(css) &&
     /\.footer-social a\[target='_blank'\]:hover\s*\{[^}]*transform: translateY\(-2px\)/.test(css),
    'the footer social icons are gold rings that lift on hover');
  ok(!/footer-bottom|footer-copy|footer-top/.test(app) &&
     !/\.footer-bottom|\.footer-copy|\.footer-top/.test(css),
    'the footer ends on its last column: no copyright bar and no duplicate back-to-top');
  ok(/\.site-footer \{[\s\S]{0,700}?padding: 48px 0 88px;/.test(css),
    'the footer closes with a tight 88px that still clears the floating actions');
  ok(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.site-footer\.footer-animate \.footer-reveal,[\s\S]{0,160}?opacity: 1;[\s\S]{0,80}?transform: none/.test(css),
    'the footer reveal is cancelled for reduced motion');

  // Phone and email read as two rows with the same rhythm as Customer Care:
  // a 12px gap on desktop and 44px tap rows (no gap) on phones.
  ok(/\.footer-contact \{\s*display: grid;\s*gap: 12px;/.test(css) &&
     /\.footer-contact-row \{[\s\S]{0,200}?line-height: 1\.4;/.test(css),
    'the footer contact lines are a 12px grid, not one 2.2 line-height block');
  ok(!/lineHeight: 2\.2/.test(app),
    'the footer contact block no longer pads rows with an inline line-height');
  ok(app.includes('href="tel:+201013380313"') && app.includes('href="mailto:zashmbrand@gmail.com"'),
    'the footer phone and email are tappable links');
  const phoneFooter = css.slice(css.indexOf('/* Footer links: tall enough to tap'));
  ok(/\.site-footer \.footer-contact \{\s*gap: 0;\s*\}/.test(phoneFooter) &&
     /\.site-footer \.footer-contact-row \{\s*min-height: 44px;\s*\}/.test(phoneFooter),
    'on phones the contact rows match the 44px Customer Care tap rhythm');

  // The footer is a real frame: three columns on desktop (brand, Customer Care,
  // Contact), brand across the first tablet row with the two lists beneath it,
  // and full-width blocks only once the screen is phone-width.
  ok(/\.footer-grid \{[\s\S]{0,140}?grid-template-columns: 1\.6fr 1\.15fr 1\.2fr/.test(css),
    'the footer is three columns on desktop after Quick Links was removed');
  ok(!/Quick Links/.test(app) && !/FOOTER_QUICK_LINKS/.test(app),
    'the footer no longer renders a Quick Links column');
  const tabletBlock = css.slice(css.indexOf('@media (max-width: 1023px) {'));
  const tabletFooter = tabletBlock.slice(0, tabletBlock.indexOf('@media (max-width: 768px)'));
  ok(/\.footer-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.test(tabletFooter),
    'the footer collapses to two columns on tablet');
  ok(/\.footer-brand \{ grid-column: 1 \/ -1; \}/.test(tabletFooter),
    'the brand takes the first tablet row so the two remaining columns share the second');
  ok(!/\.footer-col--care \{[^}]*grid-column: 1 \/ -1/.test(tabletFooter) &&
     !/\.footer-contact-col \{[^}]*grid-column: 1 \/ -1/.test(tabletFooter),
    'neither list spans the full row on tablet, so no column is orphaned');
  ok(/\.footer-link \{ min-height: 44px; margin-bottom: 0; \}/.test(tabletFooter) &&
     /\.footer-contact-row \{ min-height: 44px; \}/.test(tabletFooter),
    'tablet links and contact rows keep the 44px touch target');
  const phoneBlock = css.slice(css.indexOf('@media (max-width: 768px) {', css.indexOf('@media (max-width: 1023px) {')));
  ok(/\.footer-brand,\s*\.footer-contact-col \{ grid-column: 1 \/ -1; \}/.test(phoneBlock),
    'only on a phone do the brand and contact take the full width');
  ok(/\.footer-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/.test(phoneBlock),
    'the phone footer is a single column');
  ok(!/\.footer-col--quick/.test(css),
    'the removed Quick Links column leaves no dead CSS behind');
  ok(!/\.footer-col--care \{[\s\S]{0,200}?grid-template-columns:/.test(phoneBlock),
    'Customer Care stays one column on a phone, so all three links read as one balanced list');
  ok(/bottom: calc\(50% - 10px\)/.test(css),
    'the footer hover underline is pinned to the text line, not the 44px tap box');
  ok(!app.includes('footer-animate') &&
     !app.includes('footer-revealed'),
    'the footer is always visible: no reveal observer, no hidden columns');
}

// ─── [12] header/nav badges + governorate suggestions ──────────────────────
console.log('\n[12] badge proximity and governorate copy');
{
  const header = read('src/components/shop/Header.js');
  const mobileNav = read('src/components/shop/MobileNav.js');
  const cartPage = read('src/pages/CartPage.js');
  const productPage = read('src/pages/ProductPage.js');

  // The badge must be positioned against the 20px icon, not the 42px hit area:
  // otherwise it floats ~19px away from the glyph.
  ok(/const iconWrapStyle = \{[\s\S]*?position: 'relative'[\s\S]*?\};/.test(header),
    'header icons have their own positioning box');
  eq((header.match(/style=\{iconWrapStyle\}/g) || []).length, 2,
    'both the wishlist and the bag icon use the icon box');
  ok(/<span style=\{iconWrapStyle\}>\s*<Heart/.test(header),
    'the wishlist badge is anchored to the heart icon');
  ok(/<span style=\{iconWrapStyle\}>\s*<ShoppingBag/.test(header),
    'the bag badge is anchored to the bag icon');
  const badgeStart = header.indexOf('const badgeStyle');
  const badge = header.slice(badgeStart, badgeStart + 400);
  ok(/top: -7,[\s\S]*?right: -7,/.test(badge),
    'header badges sit at the upper-right corner of the glyph');
  ok(!/top: isMobile \? -3 : -2/.test(header) && !/right: isMobile \? -2 : 0/.test(header),
    'the bag badge no longer overrides the shared position');
  eq((header.match(/aria-hidden="true"/g) || []).length, 6,
    'both header badges, the search field glyph and the three action icons are decorative for screen readers');
  ok(/aria-label=\{wishlist\?\.length > 0/.test(header),
    'the wishlist button announces its count');
  ok(/cartCount === 1 \? '' : 's'/.test(header),
    'the bag button pluralises its announced count');

  // The badge geometry moved from inline styles into .mobile-nav-badge when the
  // bar was restyled, so the guarantee is asserted on the stylesheet that now
  // owns it: still pinned to the 20px glyph, still a 15px disc.
  const navCss = readCss();
  ok(/\.mobile-nav-badge \{[^}]*top: -7px;[^}]*right: -7px;[^}]*min-width: 15px;[^}]*height: 15px;/.test(navCss),
    'the bottom-nav badge sits at the upper-right corner of the glyph too');
  ok(/aria-label=\{badge > 0 \?/.test(mobileNav),
    'bottom-nav buttons announce their badge count');
  ok(/<span[^>]*className="mobile-nav-badge"[^>]*aria-hidden="true"/.test(mobileNav),
    'the decorative sole badge number is hidden from screen readers');

  ok(!/<span lang="ar" dir="rtl">\{GOVERNORATE_AR\[city\]\}<\/span>/.test(cartPage),
    'governorate suggestions show the English name only');
  ok(/clearCanonical/.test(productPage) && /robots: 'noindex, nofollow'/.test(productPage),
    'the unknown-product view is noindex and drops its canonical');
  ok(/<h1[\s\S]{0,300}Product not found\.[\s\S]{0,20}<\/h1>/.test(productPage),
    'the unknown-product view still exposes a heading to assistive tech');

  // Product page typography: one editorial scale, and a title that keeps its
  // own size instead of being forced by the global phone heading rule.
  ok(/<h1 className="product-title">/.test(productPage) &&
     /h1:not\(\.hero-brand\):not\(\.product-title\)/.test(readCss()),
    'the product title opts out of the global phone heading override');
  ok(/\.product-title \{[\s\S]{0,200}?font-family: var\(--font-display\)/.test(readCss()) &&
     /\.product-eyebrow::after \{[\s\S]{0,220}?linear-gradient/.test(readCss()),
    'the category eyebrow draws a still gold rule above the serif title');
  ok(/\.product-details > \.product-detail-block \{\s*opacity: 1;/.test(readCss()) &&
     !/product-block-in/.test(readCss()),
    'the details column is laid out once, with no entrance animation');
  ok(/\.product-tab-underline \{[\s\S]{0,160}?bottom: -1px/.test(readCss()) &&
     /layoutId="product-tab-underline"/.test(productPage),
    'the active tab underline slides between labels');

  // Track order: the status label and its pill always share one line. The page
  // is class-driven now, so the guarantee lives in the stylesheet that owns the
  // layout: the status side is pushed to the far edge of a flex row and the
  // pill refuses to wrap.
  const track = read('src/pages/TrackOrder.js');
  const trackCss = readCss();
  ok(/className="track-status-head"[\s\S]{0,700}?className="track-status-side"[\s\S]{0,400}?className="track-status-pill"/.test(track) &&
     !/textAlign: 'right'/.test(track),
    'the tracking status sits beside "Current status" instead of under it');
  ok(/\.track-status-head \{[\s\S]{0,200}?flex-wrap: wrap/.test(trackCss) &&
     /\.track-status-side \{[\s\S]{0,200}?margin-left: auto/.test(trackCss) &&
     /\.track-status-pill \{[\s\S]{0,220}?white-space: nowrap/.test(trackCss),
    'the status pill stays on the header line and never wraps');
}

console.log('\n[13] admin image upload payload budget');
{
  const uploader = read('src/components/admin/ImageUploader.js');
  // The compression budget moved into the shared pipeline so the review form
  // and the admin uploader cannot drift apart; read it from its new home.
  const budgetSource = read('src/lib/imagePrep.js');
  const endpoint = read('api/admin/upload.js');

  // Parse the client constants so the budget is checked numerically, not by
  // trusting comments: a JSON body of {file: <dataUrl>} must stay well under
  // both the server limit and the ~4.5MB platform cap.
  const bytes = (name) => {
    const pattern = new RegExp(`const ${name} = ([0-9.]+(?: \\* [0-9]+)+);`);
    const m = budgetSource.match(pattern) || uploader.match(pattern);
    if (!m) return NaN;
    return m[1].split('*').map((part) => Number(part.trim()))
      .reduce((a, b) => a * b, 1);
  };

  eq(bytes('MAX_COMPRESSED_SIZE'), 120 * 1024, 'compressed images target 120KB');
  eq(bytes('DATAURL_LIMIT'), 1.35 * 1024 * 1024, 'the data URL is capped at 1.35MB');
  eq(bytes('MAX_FILE_SIZE'), 15 * 1024 * 1024, 'source files up to 15MB are accepted');

  // Delivery size, not upload size: a gallery image wider than 1000px ships
  // bytes no card or gallery on the site can use.
  const maxDim = Number((budgetSource.match(/const MAX_DIM = (\d+);/) || [])[1]);
  eq(maxDim, 1000, 'gallery images are capped at 1000px on the long edge');

  // Every accepted file, including tiny originals, must be re-encoded.
  ok(!/rawDirectLimit|RAW_DIRECT_LIMIT/.test(budgetSource) &&
     !/file\.size\s*<=/.test(budgetSource),
    'prepareImage does not pass any original image through unchanged');

  // Review uploads use the same delivery budget as the product gallery.
  const reviews = read('src/components/shop/ProductReviews.js');
  ok(/prepareImage\(file,\s*\{\s*maxFileSize: PHOTO_MAX_FILE,?\s*\}\)/.test(reviews) &&
     !/PHOTO_MAX_DIM|PHOTO_MAX_COMPRESSED|PHOTO_RAW_DIRECT|rawDirectLimit/.test(reviews),
    'review photos inherit the same 1000px / 120KB compression budget');

  ok(/while \(attemptDim >= 1\)/.test(budgetSource) &&
     /attemptDim = Math\.max\(1, Math\.floor\(attemptDim \* 0\.8\)\)/.test(budgetSource),
    'compression keeps adapting dimensions until the output meets its budget');

  const bodyBytes = bytes('DATAURL_LIMIT') + 64; // JSON envelope
  ok(bodyBytes < 1.5 * 1024 * 1024,
    `a prepared upload body stays under 1.5MB (${Math.round(bodyBytes / 1024)}KB)`);

  const serverBody = endpoint.match(/const MAX_BODY = (\d+) \* 1024 \* 1024;/);
  ok(serverBody && bodyBytes < Number(serverBody[1]) * 1024 * 1024,
    'the client body fits inside the server MAX_BODY');
  ok(/const MAX_DECODED = (\d+) \* 1024 \* 1024;/.test(endpoint),
    'the server still caps decoded bytes');

  const immutableCache = "cacheControl: 'public, max-age=31536000, immutable'";
  ok(read('api/_lib.js').includes(immutableCache),
    'review photos ship with immutable year-long browser caching');
  ok(endpoint.includes(immutableCache),
    'admin uploads ship with immutable year-long browser caching');
  ok(!/cacheControl: '31536000'/.test(read('api/_lib.js') + endpoint),
    'the bare numeric cacheControl value is gone');

  // One upload at a time: parallel multi-megabyte bodies saturate mobile
  // uplinks, and a dropped connection surfaces as a network error.
  ok(/const MAX_PARALLEL_UPLOADS = 1;/.test(uploader),
    'images upload sequentially');
  ok(/const UPLOAD_RETRIES = 1;/.test(uploader),
    'a failed upload is retried once');
  ok(/function isRetryableUploadError\(err\) \{[\s\S]*?status === 0[\s\S]*?status === 408[\s\S]*?status === 504[\s\S]*?\n\}/.test(uploader),
    'the retry covers dropped connections, timeouts and gateway errors');
  ok(/status === 413/.test(uploader) && /too large for the server/.test(uploader),
    'a 413 is reported as a size problem, not a network error');
  ok(/setProgress\(\{ done: 0, total: validFiles\.length \}\)/.test(uploader) &&
     /setProgress\(\{ done: 0, total: 0 \}\)/.test(uploader),
    'upload progress starts and resets with the upload');
  ok(/resized automatically/.test(uploader) && !/Maximum 5MB per image/.test(uploader),
    'the drop zone advertises the real 15MB limit');
}

// ─── [14] private-page robots meta and accessibility landmarks ──────────────
console.log('\n[14] private-page robots meta and accessibility landmarks');
{
  const seo = read('src/lib/seo.js');
  ok(/robotsFromShell\(\)/.test(seo) && /\bnoindex\b/.test(seo),
    'setPageMeta captures the shell robots policy before any page mutates it');
  ok(!/setAttribute\('content', 'index, follow'\)/.test(seo),
    'setPageMeta never rewrites robots to index, follow');
  ok(/const robotsDirective = robotsForPage\(robots\);/.test(seo) &&
     /if \(robotsDirective\) setNamed\('robots', robotsDirective\);/.test(seo),
    'all runtime robots writes go through the shell-aware helper');
  ok(!seo.includes('window.location.href'),
    'Product JSON-LD never uses the tracked full href as offers.url');
  ok(/url: offerUrl/.test(seo) && /canonicalUrl\(window\.location\.pathname/.test(seo),
    'offers.url is built from the canonical origin + pathname rule');

  const cart = read('src/pages/CartPage.js');
  for (const title of ['Shopping Bag', 'Checkout', 'Wishlist']) {
    const call = cart.match(new RegExp(`setPageMeta\\(\\{ title: '${title}'[^}]*\\}\\)`));
    ok(call && /robots: 'noindex, nofollow'/.test(call[0]),
      `the ${title} page keeps its own noindex robots meta (matching X-Robots-Tag)`);
  }

  const admin = read('src/pages/AdminApp.js');
  ok(/setPageMeta\(\{ title: 'Admin Panel'[^}]*robots: 'noindex, nofollow'/.test(admin),
    'the admin panel keeps its own noindex robots meta');

  const app = read('src/App.js');
  ok(/<main id="main-content" tabIndex=\{-1\}>[\s\S]{0,600}?<motion\.div/.test(app) && /<\/motion\.div>\s*<\/main>/.test(app),
    'storefront page content renders inside the skippable main landmark');
  ok((app.match(/<main\b/g) || []).length === 1,
    'the storefront declares exactly one main landmark');
  ok(/<a href="#main-content" className="skip-link">Skip to content<\/a>/.test(app),
    'keyboard users get a skip-to-content link before the header');
  ok(/setSiteJsonLd\(\)/.test(app),
    'the site identity JSON-LD is mounted from the app shell');
  ok(/aria-label="ZASHM on Instagram"/.test(app) && /aria-label="ZASHM on Facebook"/.test(app),
    'footer social icon links expose an accessible name');
  ok(!/<h4 style=\{titleStyle\}>/.test(app) &&
     (app.match(/<h2 className="footer-col-title">/g) || []).length === 2,
    'footer section titles use h2 so the heading order never skips a level');

  ok(/export function setSiteJsonLd\(\)/.test(seo) &&
     /'@type': 'Organization'/.test(seo) && /'@type': 'WebSite'/.test(seo),
    'Organization and WebSite structured data are defined');
  ok(/getElementById\(id\)/.test(seo) && /el\.textContent = JSON\.stringify\(data\)/.test(seo) &&
     /export function clearProductJsonLd\(\)[\s\S]*?zashm-product-jsonld/.test(seo),
    'site JSON-LD is one stable node and product cleanup only removes the product node');

  const home = read('src/pages/HomePage.js');
  ok(/<h1 className="sr-only">ZASHM — Luxury Menswear<\/h1>/.test(home),
    'the home page exposes a meaningful h1 to assistive tech');
  ok(/<div\s+className="hero-brand"/.test(home) && !/<motion\.h1/.test(home),
    'the decorative wordmark is a plain div, not the page heading');
  ok(/\.skip-link\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?\.skip-link:focus/.test(readCss()),
    'the skip link stays off-screen until it receives focus');

  const ordersApi = read('api/orders.js');
  ok(/rateLimitSharedStrict\(`placeorder:\$\{ip\}`, 30, 60 \* 60 \* 1000\)/.test(ordersApi),
    'order placement uses the fail-closed limiter with 30 attempts per IP per hour');

  const notFound = read('src/pages/NotFoundPage.js');
  ok(!/<main/.test(notFound),
    'the not-found page does not nest a second main inside the app landmark');

  const productCard = read('src/components/shop/ProductCard.js');
  ok(!/aria-label=\{`View\s/.test(productCard),
    'product cards take their accessible name from their visible content');
  ok(/role="button"\s*\n\s*tabIndex=\{0\}/.test(productCard),
    'product cards stay keyboard reachable after dropping the aria-label override');
}

// ─── [15] footer headings + repeat-customer WhatsApp copy ───────────────────
console.log('\n[15] footer headings scale on large screens and the VIP message reads correctly');
{
  const css = readCss();
  const baseTitle = css.slice(css.indexOf('.footer-col-title {'), css.indexOf('@media (max-width: 768px)', css.indexOf('.footer-col-title {')));
  ok(/font-size:\s*11px/.test(baseTitle), 'footer headings keep their 11px desktop base');

  const largeIdx = css.indexOf('@media (min-width: 1024px)');
  const largeBlock = largeIdx === -1 ? '' : css.slice(largeIdx, largeIdx + 260);
  ok(largeIdx !== -1 && /\.footer-col-title\s*\{[^}]*font-size:\s*14px/.test(largeBlock),
    'footer headings grow to 14px on large screens only');
  ok(/@media \(min-width: 769px\) and \(max-width: 1023px\) \{\s*\.footer-col-title \{\s*font-size: 13px;/.test(css),
    'tablet headings stay at 13px instead of falling back to the 11px base');
  ok(/@media \(max-width: 768px\)[\s\S]*?\.footer-col-title\s*\{[\s\S]*?font-size:\s*12\.5px/.test(css),
    'the mobile heading shrinks to fit the two-column footer');
  ok(/@media \(max-width: 420px\)[\s\S]*?\.footer-col-title\s*\{[\s\S]*?font-size:\s*12px/.test(css),
    'the very-small heading shrinks once more without dropping below 12px');

  const admin = read('src/pages/AdminApp.js');
  const vipMessage = (admin.match(/encodeURIComponent\('(شكرًا[^']*)'\)/) || [])[1] || '';
  ok(vipMessage.includes('ZASHM 🎁'), 'the repeat-customer message shows a visible gift emoji after the brand');
  ok(vipMessage.includes('كود خصم خاص بيك'), 'the message offers a personal discount code');
  ok(!vipMessage.includes('شخصي') && !vipMessage.includes('🤍'),
    'the old wording and the poorly rendered heart emoji are gone');
  ok(vipMessage.split('\\n').length === 3,
    'the WhatsApp message keeps its three-line structure');
}

// ─── [16] desktop/laptop fit and finish ─────────────────────────────────────
console.log('\n[16] large screens get a calmer layout without touching small screens');
{
  const css = readOriginalCss();
  const wideIdx = css.indexOf('@media (min-width: 1200px)');
  const wideBlock = wideIdx === -1 ? '' : css.slice(wideIdx, css.indexOf('\n}', wideIdx) + 2);
  const adminIdx = css.lastIndexOf('@media (min-width: 1024px)');
  const adminBlock = adminIdx === -1 ? '' : css.slice(adminIdx, css.indexOf('\n}', adminIdx) + 2);
  const beforeDesktop = css.slice(0, wideIdx);

  ok(wideIdx !== -1 && /\.checkout-shell\s*\{\s*max-width:\s*1360px/.test(wideBlock),
    'checkout opens at a 1360px shell on large screens only');
  ok(/\.checkout-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 380px/.test(wideBlock) &&
     /\.checkout-grid\s*\{[^}]*column-gap:\s*36px/.test(wideBlock) &&
     /\.checkout-form-card\s*\{\s*padding:\s*34px/.test(wideBlock) &&
     /\.checkout-field-row\s*\{\s*gap:\s*22px/.test(wideBlock),
    'checkout gets roomier columns and spacing on a wide screen');
  ok(/\.bag-shell\s*\{\s*max-width:\s*1360px;\s*\}/.test(wideBlock) &&
     /\.shop-content-shell,[\s\S]*?\.wishlist-shell\s*\{\s*max-width:\s*1360px !important/.test(wideBlock) &&
     /\.page-skeleton-product-container,[\s\S]*?\.page-skeleton-shop-grid\s*\{\s*max-width:\s*1360px;\s*\}/.test(wideBlock) &&
     /\.footer-shell\s*\{\s*max-width:\s*1360px/.test(wideBlock),
    'bag, shop, home, product, wishlist, skeletons and footer share one wider desktop width');
  ok(!/\.bag-shell[^{}]*\{\s*max-width:\s*1360px\s*!important/.test(wideBlock),
    'the CSS-only bag shell does not need an !important override');
  ok(/\.order-receipt\s*\{\s*max-width:\s*640px/.test(adminBlock) &&
     /\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*flex:\s*1 1 auto\s*!important/.test(adminBlock) &&
     /\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*min-width:\s*max-content\s*!important/.test(adminBlock) &&
     /\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*padding:\s*12px 10px\s*!important/.test(adminBlock) &&
     /\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*letter-spacing:\s*1px\s*!important/.test(adminBlock),
    'confirmation pills keep long labels such as CONTINUE SHOPPING inside their frame');
  ok(!/\.checkout-shell\s*\{[^}]*max-width:\s*1360px/.test(beforeDesktop) &&
     !/\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*min-width:\s*max-content/.test(beforeDesktop) &&
     !/\.admin-status-action\s*\{/.test(beforeDesktop),
    'no desktop layout rule leaks into the phone-first cascade');

  ok(adminIdx !== -1 && /\.admin-order-status-select\s*\{[^}]*min-width:\s*108px/.test(adminBlock),
    'the order status dropdown is wide enough for every status label');
  ok(/\.admin-status-action\s*\{[^}]*white-space:\s*nowrap/.test(adminBlock) &&
     /\.admin-status-action\s*\{[^}]*min-width:\s*max-content/.test(adminBlock),
    'order status chips keep their labels inside the control');
  ok(/\.admin-discount-toggle\s*\{[^}]*min-width:\s*92px/.test(adminBlock) &&
     /\.admin-discount-toggle\s*\{[^}]*white-space:\s*nowrap/.test(adminBlock),
    'Activate and Deactivate keep their labels inside the button');
  ok(/\.admin-status-confirm-yes,[\s\S]*?min-width:\s*180px/.test(adminBlock) &&
     /\.admin-order-detail-drawer,[\s\S]*?max-width:\s*520px !important/.test(wideBlock),
    'confirmation buttons and the order drawer have room on wide consoles');

  const shop = read('src/pages/ShopPage.js');
  const cart = read('src/pages/CartPage.js');
  const admin = read('src/pages/AdminApp.js');
  ok(/className="shop-content-shell"/.test(shop), 'the shop content shell is a CSS hook');
  ok(/className="wishlist-shell"/.test(cart), 'the wishlist shell is a CSS hook');
  [
    'admin-main-content', 'admin-order-status-select', 'admin-status-confirm-dialog',
    'admin-status-confirm-actions', 'admin-status-confirm-yes', 'admin-status-confirm-no',
    'admin-order-detail-drawer', 'admin-status-actions', 'admin-status-action',
    'admin-discount-toggle',
  ].forEach((cls) => {
    ok(admin.includes(`className="${cls}"`), `${cls} is a CSS hook in the admin console`);
  });

  const generated = readCss();
  ok(/\.checkout-shell\s*\{[^}]*max-width:\s*1360px/.test(generated) &&
     /\.order-receipt\s*\{\s*max-width:\s*640px/.test(generated) &&
     /\.order-confirmation-actions\s*>\s*\*\s*\{[^}]*min-width:\s*max-content\s*!important/.test(generated) &&
     /\.admin-status-action\s*\{[^}]*white-space:\s*nowrap/.test(generated),
    'the generated route sheets carry the desktop rules');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
