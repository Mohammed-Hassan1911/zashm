# Load and resilience

## Load probe

`scripts/audit/load.mjs` is dependency-free (`node:http`/`node:https`, keep-alive
sockets). It refuses non-localhost targets unless `ALLOW_REMOTE=1`.

```bash
# Local/CI ceiling check
BASE_URL=http://127.0.0.1:4321 CONCURRENCY=20 DURATION=15 node scripts/audit/load.mjs

# Staging shape check (read-only GETs)
ALLOW_REMOTE=1 BASE_URL=https://<staging> \
  TARGET_URLS="/,/shop,/product/<id>" CONCURRENCY=25 DURATION=30 \
  node scripts/audit/load.mjs
```

Thresholds: `MAX_P95_MS=2000`, `MAX_ERROR_RATE=1`, `MIN_RPS=5`. Override per
run. Record p50/p90/p95/p99, RPS, error rate, status histogram and bytes.

Notes:
- A Workers/Vercel free tier throttles at the edge before the origin; 429s are a
  finding only if the launch traffic shape is realistic.
- Never point a load test at production Supabase reads without approval; the
  catalogue read is the hot path.
- A passing local run says nothing about the CDN or database. Label it local.

## Failure-mode drills (safe, read-only)

| Failure | How to simulate | Expected |
|---|---|---|
| Database unreachable | `node scripts/test-order-outage.mjs` (points Supabase at an unreachable host) | checkout answers honestly (202/503), never a fake success |
| Catalogue read fails | block `products_public`, reload | snapshot fallback renders, no blank storefront |
| Image host down | block the storage origin | `onerror` fallback, no broken layout |
| Telegram down | notification throws in tests | order still succeeds; alert logged |
| Rate limit | burst login/checkout | 429 + `Retry-After`, no 500 |
| Double submit | fire the same order twice | one order, idempotent response |
| Offline reload | DevTools offline on `/cart` | persisted cart renders, actions explain the failure |
| Unknown product | `/product/999999999` | real 404, no shell, no crash |
| Slow API | 3.5s DB deadline | page leaves pending state with a message |

Run the existing suites first: `test-order-outage`, `test-resilience`,
`test-checkout-idempotency`, `test-stale-cart-isolation`,
`test-edge-transport`, `test-sql-concurrency`.

## Launch-day runbook

1. Freeze schema and deploys; capture `wrangler versions list` / Vercel deploy id.
2. Re-run: `npm test`, `npm run build`, `gate:production`, HTTP smoke against the
   deployed origin, browser matrix, load probe on staging.
3. Confirm backups and a fresh restore test window.
4. Cut DNS/domain, then: remove `ZASHM_STOREFRONT_NOINDEX`, set the real
   `PUBLIC_BASE_URL`/`ALLOWED_ORIGINS`/`SITEMAP_ALLOWED_ORIGINS`, regenerate the
   sitemap, and confirm `/robots.txt` points at the live origin.
5. Watch error rate, 5xx, checkout success and p95 for the first hour.
6. Rollback command ready before traffic arrives; never roll back a migration by
   hand without the SQL rollback section.

## Keep in the report

- Which environment each drill ran against.
- Exact statuses and timings observed.
- Anything that could not be exercised (live admin writes, real payment,
  external uptime monitor) as **unverified**, not as passing.
