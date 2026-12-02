---
name: Launch Audit
description: "Full pre-launch verification for ZASHM across UI/UX, frontend, backend, security, performance, accessibility, SEO, load and resilience. Use when the owner is about to launch, asks for a complete test of the website, or wants a go / no-go decision with evidence. Orchestrates the project skills, runs the audit scripts in scripts/audit/, and produces a severity-ordered report."
---

# Launch Audit (ZASHM)

## Mission

Prove the storefront is launch-ready — or name exactly what blocks it. The
deliverable is a **go / launch-with-conditions / no-go** decision backed by
commands run, numbers measured and pages exercised, not assumptions.

This skill is the orchestrator. Load the area skills it calls:

| Area | Skill |
|---|---|
| Security, authz, RLS, secrets | `security-auditing` |
| API, sessions, validation, rate limits | `backend-api` |
| Schema, grants, migrations | `supabase-database` |
| Catalog, cart, checkout, coupons, stock | `ecommerce-engineering` |
| React/Vite UI, routing, Zustand | `frontend-expert` |
| Visual/UX/a11y/brand | `ui-ux-design` |
| Metadata, CWV, bundles | `seo-performance` |
| Tests and journey proof | `testing-qa` |
| Release order, rollback | `production-devops` |
| Final diff review | `senior-code-review` |

## Non-negotiables

1. **Read-only until approved.** Never log in as a real user, place a real
   order, run production SQL, rotate secrets, change DNS/Vercel/Supabase, or
   deploy without explicit owner approval. Use synthetic data; never print
   tokens, cookies, PII or order records.
2. **Measure, don't guess.** Every performance, security and UX claim needs a
   command or a measured value next to it.
3. **Separate proof classes.** Label each result *static*, *local build*,
   *browser* or *production*. Never present a local check as production proof.
4. **A skipped check is not a pass.** Say "not verified" and why.
5. **Blocker first.** A pricing hole or auth bypass outranks a 1px spacing nit.

## Entry points

```bash
# 0. Baseline
git status --short && git log --oneline -3
npm test                     # SQL suite must actually run (ZSHM_REQUIRE_SQL_TESTS=1 in CI)
npm run build                # READY TO DEPLOY
npm audit --omit=dev

# 1. Build the production artifact exactly as the edge will serve it
ZASHM_BUILD_DIR=build-production \
  VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=… \
  PUBLIC_BASE_URL=… ALLOWED_ORIGINS=… SITEMAP_ALLOWED_ORIGINS=… \
  npm run build
npm run gate:production
npx wrangler deploy --dry-run --config wrangler.production.toml

# 2. Serve the artifact locally (or point at the deployed Worker)
python3 -m http.server 4321 --directory build-production

# 3. HTTP / edge smoke (read-only)
BASE_URL=http://127.0.0.1:4321 node scripts/audit/smoke.mjs
BASE_URL=https://<deployed-origin> ALLOWED_ORIGIN=https://<deployed-origin> \
  node scripts/audit/smoke.mjs

# 4. Browser matrix (real Chrome, no new dependency)
BASE_URL=https://<deployed-origin> PRODUCT_ID=<real-id> \
  VIEWPORTS=320,375,414,768,1024,1440 node scripts/audit/browser.mjs

# 5. Load / soak — staging first, localhost by default
BASE_URL=http://127.0.0.1:4321 CONCURRENCY=20 DURATION=15 \
  node scripts/audit/load.mjs
ALLOW_REMOTE=1 BASE_URL=https://<staging> TARGET_URLS="/,/shop,/product/<id>" \
  CONCURRENCY=25 DURATION=30 node scripts/audit/load.mjs
```

`scripts/audit/smoke.mjs` auto-detects a plain static preview and marks
API/header checks **skipped** instead of passing them. Run it against the real
Worker before declaring a security result.

## Coverage matrix

Follow [AUDIT-MATRIX.md](AUDIT-MATRIX.md). It lists, per area, what to inspect,
the expected result, and the evidence to capture. Do not mark an area complete
without evidence.

## Load and resilience

Follow [LOAD-AND-RESILIENCE.md](LOAD-AND-RESILIENCE.md): capacity envelope,
degradation paths (database down, image host down, Telegram down, rate limits),
and the launch-day runbook.

## Reporting

Use [REPORT-TEMPLATE.md](REPORT-TEMPLATE.md). Findings are severity-ordered with
location, evidence, impact, fix and verification. End with an explicit
recommendation and a list of what remains unverified.

## Definition of done

- [ ] Baseline and artifact gates recorded.
- [ ] `npm test` result stated; SQL suite actually ran.
- [ ] `npm run build` and `gate:production` pass.
- [ ] HTTP smoke run against the deployed origin (not only localhost).
- [ ] Browser matrix run at 320/375/414/768/1024/1440; console clean.
- [ ] Load probe run with p95, error rate and RPS recorded.
- [ ] Degradation paths exercised (order outage, catalogue fallback, 404s).
- [ ] Each finding has evidence and a verification step.
- [ ] Unverified surfaces named (live admin writes, backups, uptime, domain).
- [ ] No secret, cookie, PII or real order appears in the report.
