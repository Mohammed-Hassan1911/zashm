# Audit matrix

Statuses: **PASS** (evidence), **FAIL** (finding), **N/A**, **UNVERIFIED** (say
why). Never leave a row blank.

## 1. Security

| Check | How | Expected |
|---|---|---|
| Anonymous admin API | `GET /api/admin/products` | 401/403, JSON, no key |
| Method guards | `GET /api/orders`, `PUT /api/admin/*` | 405/401, not the mutation |
| Validation | empty `{}` and malformed JSON to `/api/orders` | 400/422, never 500 |
| CORS allow-list | `OPTIONS` with real origin vs `https://evil.example` | real origin 204 + echoed; evil not echo |
| CSRF | POST without `X-CSRF-Token` | 401/403 |
| Session cookie | any auth response | `HttpOnly; Secure; SameSite=Strict` |
| IDOR | tracking/session/order ids from another owner | 403/404, never data |
| Rate limits | burst on `/api/auth/login`, `/api/orders` | 429 with `Retry-After`, no lockout bypass |
| Secrets | scan main bundle; `git grep` for keys | no service-role JWT, DB URL, bot token |
| Headers | `/` | CSP without `unsafe-eval`, HSTS, nosniff, DENY, Referrer, Permissions |
| Sensitive paths | `/.env`, `/.git/config`, `/package.json` | 404/403 |
| RLS | `supabase/*.sql` + live REST with the anon key | base `products` unreadable; `users/orders/coupons` denied |
| Uploads | admin image upload | type/size enforced, bucket not public-writable |
| Logging | `api/_lib` error paths | no PII, no secrets in logs |

## 2. Functional journeys (synthetic data)

| Journey | Expected |
|---|---|
| Home → shop → product | catalogue renders, filters/sort work, no console errors |
| Product variants | size/colour combinations drive stock, price and gallery |
| Add to bag → cart → checkout | totals server-authoritative; reload persists; qty/remove work |
| Coupon | valid/invalid/expired/min-spend all explained |
| Place order (staging only) | pending state, success, idempotent retry |
| Track order | wrong token refused; right token shows the summary |
| Wishlist | persists, badge count correct |
| Size finder | X-only dismissal; result selects a size |
| Search/404 | unknown route and product are real 404s |
| Admin login | staff roles gated; logout clears session |
| Admin orders/products | list/pagination/edit/status; destructive actions confirm |

## 3. UI / UX & responsive

| Check | Widths | Expected |
|---|---|---|
| Horizontal scroll | 320/375/414/768/1024/1440 | none |
| Tap targets | ≤768 | controls ≥44px (hard floor 24px) |
| Sticky/fixed | all | header, dock, WhatsApp never overlap or cover content |
| Text size | all | body ≥12px, readable contrast |
| States | key views | loading, empty, error, success all designed |
| RTL/Arabic | where used | direction, alignment, no clipped glyphs |
| Reduced motion | 375 | ticker/animations static |
| Keyboard | all | visible focus, logical order, modals trapped + Escape |
| 200% zoom | 1280 | reflows without horizontal scroll |

## 4. Accessibility (WCAG 2.2 AA)

Contrast ≥4.5:1 text / 3:1 UI, one `h1` per page, landmarks, form labels and
error association, alt text, named controls, focus visible, no keyboard trap,
zoom allowed, reduced motion. Use the browser audit's AX tree plus manual tab.

## 5. Performance

| Metric | Budget |
|---|---|
| LCP (lab, cold) | ≤2.5s |
| CLS | ≤0.1 |
| INP / long tasks | INP ≤200ms |
| TTFB | ≤800ms |
| Main JS + CSS | review gzip size and splitting |
| Images | modern format, sized, lazy below the fold |
| Fonts | `font-display: swap`, no layout shift |
| Caching | hashed assets immutable; HTML revalidated |

Record raw values; do not average away a bad route.

## 6. SEO

Unique title/description, absolute canonical, OG/Twitter, valid JSON-LD,
robots.txt with same-origin sitemap, valid sitemap without private URLs, real
404s, private routes `noindex`, crawlable links, hreflang if bilingual.

## 7. Backend & data integrity

Server-authoritative money, stock never negative, atomic order lifecycle,
coupon usage in the same transaction, idempotency keys, timeouts mapped to an
honest 202/503, no N+1 or unbounded reads, migrations idempotent with rollback.

## 8. Resilience

See [LOAD-AND-RESILIENCE.md](LOAD-AND-RESILIENCE.md). Exercise: database down,
image host down, Telegram down, rate limit, 404, slow API, double submit,
offline reload.

## 9. Deployment readiness

Env vars present and separated, CI green, artifact hash matches the deployed
bundle, rollback version recorded, backups verified, monitoring/alerting live,
runbook written, domain-cutover steps (noindex removal, robots/sitemap origin,
allowed origins, Supabase redirect URLs) listed.
