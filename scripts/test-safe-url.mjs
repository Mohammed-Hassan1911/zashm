/**
 * Checkout's "Track your order" button must never navigate off-site, even if
 * a corrupted server payload supplies an absolute URL from another origin.
 *
 *   node scripts/test-safe-url.mjs
 */
import { safeSameOriginPath } from '../src/lib/safe-url.mjs';

let pass = 0;
let fail = 0;
function ok(condition, label, detail = '') {
  if (condition) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}
function eq(actual, expected, label) {
  ok(actual === expected, label, `got ${actual}, expected ${expected}`);
}

const ORIGIN = 'https://zashm.za-shm.workers.dev';

console.log('\n[1] same-origin tracking URLs');
{
  eq(safeSameOriginPath('/track?track=ZSH-1&tk=abc', ORIGIN), '/track?track=ZSH-1&tk=abc',
    'a normal relative tracking URL is kept intact');
  eq(safeSameOriginPath(`${ORIGIN}/track?tk=abc`, ORIGIN), '/track?tk=abc',
    'a same-origin absolute URL is reduced to a safe path');
  eq(safeSameOriginPath('track?tk=abc', ORIGIN), '/track?tk=abc',
    'a bare relative URL resolves on the current origin');
  eq(safeSameOriginPath('/track#details', ORIGIN), '/track#details',
    'an in-page fragment is preserved');
}

console.log('\n[2] off-site and unsafe values fall back');
{
  eq(safeSameOriginPath('https://evil.example/steal', ORIGIN), '/track',
    'a foreign absolute URL is rejected');
  eq(safeSameOriginPath('//evil.example/steal', ORIGIN), '/track',
    'a protocol-relative foreign URL is rejected');
  eq(safeSameOriginPath('javascript:alert(1)', ORIGIN), '/track',
    'a javascript: URL is rejected');
  eq(safeSameOriginPath('data:text/html,<script>alert(1)</script>', ORIGIN), '/track',
    'a data: URL is rejected');
  eq(safeSameOriginPath('', ORIGIN), '/track', 'an empty value falls back');
  eq(safeSameOriginPath(null, ORIGIN), '/track', 'a null value falls back');
  eq(safeSameOriginPath({ toString: () => '/track' }, ORIGIN), '/track',
    'a non-string value falls back');
  eq(safeSameOriginPath('https://evil.example/steal', ORIGIN, '/shop'), '/shop',
    'a custom fallback is honoured');
  eq(safeSameOriginPath('/track', 'not a url'), '/track',
    'a broken origin fails closed to the fallback');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
