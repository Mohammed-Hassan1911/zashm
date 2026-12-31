/**
 * Static contract tests for the Match & Unlock reward-game drawer.
 *
 * The game stays isolated from checkout/pricing/order code and never embeds a
 * discount code: /api/game issues the reward server-side.
 *
 *   node scripts/test-memory-game.mjs
 */
import { readFileSync } from 'node:fs';
import { readCss } from './lib/css-source.mjs';

const game = readFileSync(new URL('../src/components/shop/MemoryDiscountGame.js', import.meta.url), 'utf8');
const product = readFileSync(new URL('../src/pages/ProductPage.js', import.meta.url), 'utf8');
const home = readFileSync(new URL('../src/pages/HomePage.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.js', import.meta.url), 'utf8');
const css = readCss();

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
  ok(/linearGradient/.test(art) && /GameCardBack/.test(art) && /GiftBoxArt/.test(art),
    'bespoke gold SVG art, card back and luxury gift box');
  eq((game.match(/const TOTAL_TIME = 35;/) || []).length, 1, '35-second timer');
  ok(/\[\.\.\.GAME_ART, \.\.\.GAME_ART\]/.test(game), '12 cards built from 6 pairs');
  ok(/Time out/.test(game) && /Play again/.test(game) && /Wasted/.test(game), 'timeout shows Wasted curtain with Time out and Play again');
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
  ok(/if \(autoStart\) startTimer\(\)/.test(game), 'countdown completion starts the 35-second timer on a fresh deck');
  ok(/const COUNTDOWN_SECONDS = 3;/.test(game) && /launchCountdown\(sessionId\)/.test(game),
    'Start runs a 3-2-1 countdown before play');
  ok(/initial=\{reduceMotion \? false : \{ opacity: 0 \}\}\s*animate=\{\{ opacity: 1 \}\}/.test(game)
    && !/scale: 0\.7|scale: 1\.35|backdropFilter: 'blur/.test(game),
    'countdown uses a gentle fade without scaling, exit bounce or blur');
  ok(/onClick=\{playAgain\}/.test(game) && /status === 'idle' && \(/.test(game) && />\s*Start\s*<\/button>/.test(game),
    'only a Start control is shown before play (no top Again during play)');
  ok(/status !== 'playing'/.test(game) && !/if \(status === 'idle'\) \{\s*setStatus\('playing'\)/.test(game),
    'cards cannot start the game — only the Start control does');
  ok(/Press Start · 3‑2‑1 · 35 seconds/.test(game), 'idle hint is short and states the countdown and timer');
  ok(/Time out/.test(game) && /Play again/.test(game) && /status === 'lost'/.test(game) && /Wasted/.test(game), 'timeout shows a clear Wasted/Time out state with a Play again action');
  ok(/const MISMATCH_PENALTY = 2;/.test(game) && /const FLIP_BACK_MS = 360;/.test(game) && /const COUNTDOWN_BEAT_MS = 700;/.test(game),
    'faster flip-back, snappier countdown and 2-second mismatch penalty');
  ok(/aria-label="Open your gift"/.test(game) && /Tap to open/.test(game) && /setGiftOpened\(true\)/.test(game),
    'win reveals a tappable gift box that opens the reward');
  ok(/rewardType === 'fixed' \? `\$\{rewardValue\} EGP OFF` : `\$\{rewardValue\}% OFF`/.test(game) && /setRewardValue/.test(game),
    'opened gift shows the server-provided percentage or fixed EGP discount');
  ok(/valid on any product/.test(game) && !/valid on selected products/.test(game),
    'gift says single use at checkout and valid on any product');
  ok(/cornerStyle/.test(game) && /radial-gradient\(85% 65%/.test(game),
    'framed gold-lit vault replaces the plain board');
  const artSrc = readFileSync(new URL('../src/components/shop/GameCardArt.js', import.meta.url), 'utf8');
  ok(/transform="translate\(8 8\) scale\(0\.75\)"/.test(artSrc),
    'card artwork is scaled down inside a refined frame');
  ok(/gift-gold/.test(artSrc) && /gift-halo/.test(artSrc) && /translateY\(-9px\)/.test(artSrc),
    'gift box has gold gradients, sparkles and a lifting lid');
  ok(!/setGameScope|gameScope/.test(game), 'status handling does not reference removed targeting/referral state');
  ok(/action: 'start'/.test(game) && /rewardLocked/.test(game) && /activeReward/.test(game),
    'storefront shows the server-held reward again on return until used or expired');
  ok(/const heldRewardRef = useRef\(null\)/.test(game), 'held reward is cached in memory only, not persisted');
  ok(/data\.rewardLocked[\s\S]{0,160}?rememberReward\(data\.activeReward\)/.test(game),
    'status prefetch stores the visitor held reward for instant reopening');
  ok(/heldRewardRef\.current = null/.test(game), 'server revalidation clears a stale cached reward');
  {
    const openFn = game.slice(game.indexOf('const openDrawer ='), game.indexOf('const playAgain ='));
    const paintIdx = openFn.indexOf('showHeldReward(cached)');
    const refreshIdx = openFn.indexOf('beginSession({ prefill: cached })');
    ok(/heldRewardRef\.current/.test(openFn) && paintIdx > 0 && refreshIdx > paintIdx,
      'cached held reward is painted before the background server refresh');
    ok(/setStarting\(!hadPrefill\)/.test(game) && /prefill/.test(game),
      'background refresh does not replace the held offer with a loading state');
  }
  {
    const lockedIdx = game.indexOf('const locked = Boolean(data && data.rewardLocked');
    const noRewardsIdx = game.indexOf("if (!rewardReady)");
    ok(lockedIdx > 0 && noRewardsIdx > lockedIdx,
      'a held reward is shown before the no-rewards early return (reopening the game keeps the offer)');
  }
  ok(/Retry reward/.test(game), 'claim failure offers a retry');
  ok(/triggerRef\.current\?\.focus/.test(game), 'focus returns to the trigger on close');
  ok(/body\.style\.position = 'fixed'/.test(game) && /window\.scrollTo\(0, scrollY\)/.test(game), 'background scroll is locked and restored');
  ok(/size-finder-overlay/.test(game) && /size-finder-dialog/.test(game), 'reuses the luxury size-finder drawer styling');
  ok(!/MemoryDiscountGame/.test(product), 'game is not mounted in the product page section');
  ok(!/MemoryDiscountGame/.test(home), 'game is not part of the home page content');
  ok(/\{currentPage === 'home' && !cartOpen && <MemoryDiscountGame \/>\}/.test(app),
    'floating game is mounted on the home page only, like WhatsApp, and hidden with the bag open');
  ok(/\.whatsapp-fab\s*\{[^}]*opacity:\s*0\.8/.test(css) && /\.game-fab\s*\{[^}]*opacity:\s*0\.8/.test(css),
    'both floating actions are slightly translucent');
  ok(/\.whatsapp-fab:hover,[\s\S]*?\.whatsapp-fab:focus-visible\s*\{[^}]*opacity:\s*1/.test(css) &&
     /\.game-fab:hover,[\s\S]*?\.game-fab:focus-visible\s*\{[^}]*opacity:\s*1/.test(css),
    'both floating actions become fully opaque on hover/focus');
  ok(/createPortal\(/.test(game) && /document\.body/.test(game) && /className="game-fab"/.test(game),
    'floating game renders a portalled FAB on the opposite side of WhatsApp');
  ok(/\.whatsapp-fab\s*\{[^}]*left:\s*calc\(24px/.test(css) && /\.game-fab\s*\{[^}]*right:\s*calc\(24px/.test(css),
    'game FAB sits on the opposite side from the left-aligned WhatsApp FAB');
  ok(/body\.game-drawer-open \.whatsapp-fab/.test(css) && /body\.game-drawer-open \.game-fab/.test(css),
    'both floating actions hide while the game drawer is open');
}

console.log('\n[3] storefront isolation');
{
  const codeOnly = game.replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/\buseStore\b|apiFetch\([^)]*orders|applyDiscount|\bsetPage\b|cartSubtotal|computeCouponDiscount|\/admin\/|\/checkout/i.test(codeOnly),
    'no store, cart, pricing, order or coupon references');
}

console.log(`\nmemory-game: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
