# Launch audit report template

```markdown
# ZASHM launch audit — <date>

## Recommendation

**GO / GO WITH CONDITIONS / NO-GO**

One paragraph: what was exercised, what blocks launch (if anything), and the
single most important residual risk.

## Scope and method

- Commit: `<sha>` · Branch: `<name>` · Working tree: clean/dirty
- Environments: local build `<dir>` · deployed `<origin>` (`<version id>`)
- Commands run: `<npm test>`, `<npm run build>`, `<gate:production>`,
  `<smoke>`, `<browser>`, `<load>`
- Proof classes: static / local build / browser / production (label each table)

## Results by area

| Area | Result | Evidence |
|---|---|---|
| Tests | 52 suites / N assertions / 0 failed | `npm test` |
| Build & gate | READY TO DEPLOY | `npm run build`, `gate:production` |
| Security headers | PASS | `smoke.mjs` |
| CORS / CSRF / authz | PASS | `smoke.mjs`, suites |
| Functional journeys | PASS | `browser.mjs`, `test-e2e` |
| Responsive 320–1440 | PASS | `browser.mjs` |
| Accessibility | PASS | AX tree + manual tab |
| Performance | LCP … / CLS … / TTFB … | `browser.mjs` |
| Load | p95 … / RPS … / 0 errors | `load.mjs` |
| SEO | PASS | sitemap/robots/meta checks |
| Resilience drills | PASS | suites + manual |
| Deployment readiness | PASS | hashes, rollback, runbook |

## Findings

### [Blocker] <title>
Location: `path:line` / URL / screen
Evidence: <what was observed, how reproduced>
Impact: <concrete failure>
Fix: <smallest correct change>
Verification: <command/test>
Approval: required

### [High] …
### [Medium] …
### [Low] …

## Verified evidence

- `<command>` → `<exact result>`
- Live bundle `<asset>` sha256 matches `build-production`.
- Viewports measured: 320/375/414/768/1024/1440.

## Not verified

- Live admin login/writes (no synthetic staff account in production).
- Supabase backup restore (no management token in this environment).
- External uptime/alerting.
- Domain-cutover environment changes.
- Vercel middleware runtime (Worker is the public origin).

## Residual risks

- <risk> — <why accepted> — <mitigation/owner>

## Next actions

1. <blocker/high fix + verification>
2. <condition before launch>
3. <post-launch watch item>
```
