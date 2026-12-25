/**
 * Static contract tests for the Match & Unlock reward-game drawer.
 *
 * The game stays isolated from checkout/pricing/order code and never embeds a
 * discount code: /api/game issues the reward server-side.
 *
 *   node scripts/test-memory-game.mjs
 */
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../src/components/shop/MemoryDiscountGame.js', import.meta.url), 'utf8');
const product = readFileSync(new URL('../src/pages/ProductPage.js', import.meta.url), 'utf8');
const home = readFileSync(new URL('../src/pages/HomePage.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(value, label) {
  if (value) { pass += 1; if (process.env.VERBOSE) console.log(`  ok  ${label}`); }
  else { fail += 1; console.log(`  FAIL ${label}`); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, `${label}${a === e ? '' : `\n       expected ${e}\n       actual   ${a}`}`);
}

console.log('\n[1] game contract');
{
  const art = readFileSync(new URL('../src/components/shop/GameCardArt.js', import.meta.url), 'utf8');
  eq((art.match(/id: '[a-z]+', label:/g) || []).length, 6, '6 distinct luxury art pieces');
  ok(/linearGradient/.test(art) && /GameCardBack/.test(art), 'bespoke gold SVG art with a matching card back');
  eq((game.match(/const TOTAL_TIME = 30;/) || []).length, 1, '30-second timer');
  ok(/\[\.\.\.GAME_ART, \.\.\.GAME_ART\]/.test(game), '12 cards built from 6 pairs');
  ok(/Play again/.test(game), 'Play again control exists');
  ok(/action: 'start'/.test(game) && /action: 'reward'/.test(game), 'starts a server play session and redeems the reward server-side');
  ok(!/VITE_GAME_REWARD_CODE|sessionStorage|GAME_REWARD_CODE/.test(game), 'no client-exposed reward code or bypassable client cap');
}

console.log('\n[2] drawer placement and accessibility');
{
  ok(/Play a game and get a discount/.test(game), 'drawer trigger has the requested label');
  ok(/aria-haspopup="dialog"/.test(game) && /aria-expanded=\{open\}/.test(game), 'trigger announces its dialog state');
  ok(/role="dialog"/.test(game) && /aria-modal="true"/.test(game), 'drawer is an accessible modal dialog');
  ok(/event\.key === 'Escape'/.test(game) && /closeDrawer\(\)/.test(game), 'Escape closes the drawer');
  ok(/focusFirstElement/.test(game) && /trapTabKey/.test(game) && /redirectOutsideFocus/.test(game), 'reuses the shared modal focus trap');
  ok(/if \(autoStart\) startTimer\(\)/.test(game), 'countdown completion starts the 30-second timer on a fresh deck');
  ok(/const COUNTDOWN_SECONDS = 3;/.test(game) && /launchCountdown\(sessionId\)/.test(game),
    'Start runs a 3-2-1 countdown before play');
  ok(/initial=\{reduceMotion \? false : \{ opacity: 0 \}\}\s*animate=\{\{ opacity: 1 \}\}/.test(game)
    && !/scale: 0\.7|scale: 1\.35|backdropFilter: 'blur/.test(game),
    'countdown uses a gentle fade without scaling, exit bounce or blur');
  ok(/onClick=\{playAgain\}/.test(game) && /status === 'idle' \? 'Start \/ Shuffle' : 'Play again'/.test(game),
    'Start / Shuffle and Play again both run the countdown');
  ok(/status !== 'playing'/.test(game) && !/if \(status === 'idle'\) \{\s*setStatus\('playing'\)/.test(game),
    'cards cannot start the game — only the Start control does');
  ok(/Press Start \/ Shuffle for a 3/.test(game), 'idle hint tells the shopper to press Start / Shuffle');
  ok(/const MISMATCH_PENALTY = 2;/.test(game) && /const FLIP_BACK_MS = 420;/.test(game),
    'mismatches cost 2 seconds and flip back faster for a harder challenge');
  const artSrc = readFileSync(new URL('../src/components/shop/GameCardArt.js', import.meta.url), 'utf8');
  ok(/transform="translate\(8 8\) scale\(0\.75\)"/.test(artSrc),
    'card artwork is scaled down inside a refined frame');
  ok(/Retry reward/.test(game), 'claim failure offers a retry');
  ok(/triggerRef\.current\?\.focus/.test(game), 'focus returns to the trigger on close');
  ok(/body\.style\.position = 'fixed'/.test(game) && /window\.scrollTo\(0, scrollY\)/.test(game), 'background scroll is locked and restored');
  ok(/size-finder-overlay/.test(game) && /size-finder-dialog/.test(game), 'reuses the luxury size-finder drawer styling');
  ok(/<MemoryDiscountGame \/>/.test(product) && product.indexOf('<SizeFinder') < product.indexOf('<MemoryDiscountGame />'), 'mounted directly under Find my size');
  ok(!/MemoryDiscountGame/.test(home), 'removed from the home page');
}

console.log('\n[3] storefront isolation');
{
  const codeOnly = game.replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/\buseStore\b|apiFetch\([^)]*orders|applyDiscount|\bsetPage\b|\border\b|\bcart\b|\bprice\b|\bcoupon\b/i.test(codeOnly), 'no store, cart, pricing, order or coupon references');
}

console.log(`\nmemory-game: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
