# ZASHM launch audit — 2026-12-02

## Recommendation

**GO WITH CONDITIONS.** No blocking defect was found in 572 browser checks and
116 live HTTP checks. The conditions are operational, not code: confirm a
Supabase backup/restore, attach uptime + error alerting, and drop the staging
`noindex` at domain cutover. See “Not verified” for what this environment could
not prove.

- Commit audited: `d9566d8` (working tree had the audit tooling only)
- Deployed origin: `https://zashm.za-shm.workers.dev`
- Worker version: `bcff28c3-0655-4ff6-b524-b55d65b2c1b2` (100%)
- Rollback: `npx wrangler rollback a4492a9b-a11c-4e1a-85f1-a80cac628574 --config wrangler.production.toml`

## Method

| Step | Command | Result |
|---|---|---|
| Test suite | `npm test` | 52 suites / 4,734 assertions / 0 failed (SQL suite ran on PostgreSQL 17) |
| Build | `npm run build` | `READY TO DEPLOY` |
| Production gate | `npm run gate:production` | `READY: 0 problem(s)` |
| Edge smoke (live) | `BASE_URL=https://zashm.za-shm.workers.dev node scripts/audit/smoke.mjs` | 116 passed / 0 failed / 0 skipped |
| Browser matrix | `VIEWPORTS=320,375,414,768,1024,1440 node scripts/audit/browser.mjs` | 572 passed / 0 failed / 139 warnings |
| Load (10 × 15s) | `CONCURRENCY=10 DURATION=15 node scripts/audit/load.mjs` | 651 req · 41.2 rps · p95 412ms · 0 errors |
| Load (50 × 8s) | `CONCURRENCY=50 DURATION=8 node scripts/audit/load.mjs` | 773 req · ~96 rps · p95 1,161ms · 0 errors |
| Artifact parity | sha256 vs `build-production` | `index-qdT60OEe.js`, `index-DZi7fPXW.css`, vendor bundles identical |

## What passed

- **Security:** CSP without `unsafe-eval`, HSTS, `nosniff`, `DENY`, Referrer and
  Permissions policies; no CORS wildcard; allowed origin echoed with credentials,
  `evil.example` refused; anonymous admin API 401; empty/malformed order 400/422
  (never 500); tracking GET without a token returns `found:false` and leaks no
  order fields; `.env`, `.git/config`, `package.json`, wrangler config not served;
  no service-role JWT, DB URL, bot token or Upstash secret in the bundle.
- **404s:** `/this-page-does-not-exist`, `/product/999999999`, `/shop/nope` and
  unknown `/api/*` are real 404s with no stack trace; products added after a
  deploy still resolve through `products_public`.
- **UI/UX:** no horizontal scroll at 320/375/414/768/1024/1440; one `h1` per
  page; no broken images; no missing `alt`; the mobile dock is present at ≤768,
  not covered, and sits below the header; WhatsApp stays above the dock;
  desktop hides the dock; the moving ticker stands still under
  `prefers-reduced-motion`.
- **Metadata/SEO:** unique title/description, absolute canonical, OG/Twitter,
  JSON-LD on the product page, valid same-origin sitemap without admin/cart
  URLs, robots.txt names the live sitemap, private routes are `noindex`.
- **Performance:** CLS 0–0.002 on every route; warm LCP 252–544ms; TTFB 96–190ms
  warm; main transfer 41KB (`index`), 48KB (`vendor-react`), 40KB
  (`vendor-motion`); three woff2 faces at 36–40KB each; hashed assets immutable
  and compressed; HTML revalidated.
- **Resilience:** `test-order-outage`, `test-checkout-idempotency`,
  `test-resilience`, `test-stale-cart-isolation`, `test-sql-concurrency` pass;
  under 50-way load there were zero 429/5xx responses.

## Findings

### [Medium] First-hit cold start exceeds the TTFB budget

Location: edge, first navigation of a fresh browser
Evidence: 320px home TTFB 3,199ms / LCP 5,876ms; 414px home TTFB 2,420ms /
LCP 2,536ms. Every warm navigation in the same session is 96–190ms TTFB and
252–544ms LCP. Cache-disabled cold reload at 375px: TTFB 808ms, FCP 1,616ms.
Impact: the very first visitor from a cold edge/DNS path can wait ~2–3s for
HTML; subsequent visitors are fast.
Fix: none required in code. Watch the first-hour p95 after cutover; if it
persists, add a synthetic warm-up monitor hitting `/` every minute.
Verification: re-run `scripts/audit/load.mjs` and the browser matrix after the
domain cutover.
Approval: not required (operational).

### [Low] Decorative header icon is exposed as an unnamed image

Location: `.zashm-header-search > svg` (button has `aria-label="Search products"`)
Evidence: `Accessibility.getFullAXTree` lists one `image` node with an empty
name on the home page.
Impact: screen readers may announce a nameless “image” inside an already
labelled button.
Fix: add `aria-hidden="true"` to the lucide icon in that button (and the same
pattern elsewhere).
Verification: re-run the AX pass in `scripts/audit/browser.mjs`.
Approval: required before editing UI.

### [Low] Desktop footer targets rely on the WCAG 2.5.8 spacing exception

Location: `.footer-wordmark` (23px tall), `.footer-link` (18.2px tall, 10px gap)
Evidence: measured at 1024/1440px; 24px circles centred on adjacent targets do
not intersect (28.2px centre distance), so SC 2.5.8 passes via the spacing
exception. Phone widths already give the links a 44px target.
Impact: none today; a future layout that tightens the 10px gap would fail.
Fix (optional hardening): `min-height: 24px` or 4px vertical padding.
Verification: browser matrix sub-24px check.
Approval: required before editing UI.

### [Info] Staging origin is globally `noindex`

`X-Robots-Tag: noindex, nofollow, noarchive` is applied to the whole
`*.workers.dev` origin. This is correct for staging and **must be removed at
domain cutover** (`ZASHM_STOREFRONT_NOINDEX` / `ZASHM_TEMP_WORKERS_DEV`), along
with `PUBLIC_BASE_URL`, `ALLOWED_ORIGINS`, `SITEMAP_ALLOWED_ORIGINS` and the
Supabase redirect URLs.

## Not verified (cannot be proven from this environment)

- Live admin login and write paths (no synthetic staff account in production).
- Supabase backup/restore (no management token or DB connection string here).
- External uptime/alerting and the first-hour production traffic shape.
- Vercel middleware runtime (the Worker is the public origin).
- Payment-provider webhooks (the storefront is cash-on-delivery today).
- Real-device Safari/Firefox rendering (Chrome DevTools emulation only).

## Tooling installed

- Skill: `.opencode/skills/launch-audit/` (`SKILL.md`, `AUDIT-MATRIX.md`,
  `LOAD-AND-RESILIENCE.md`, `REPORT-TEMPLATE.md`).
- Scripts: `scripts/audit/smoke.mjs`, `scripts/audit/load.mjs`,
  `scripts/audit/browser.mjs`, `scripts/audit/lib/cdp.mjs`.
- npm: `audit:smoke`, `audit:browser`, `audit:load`, `audit:launch`.
- No dependency was added; the browser pass uses Node’s global WebSocket and an
  installed Chrome/Chromium.
