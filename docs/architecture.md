# TriScout — target architecture

**Status:** proposal. No files have been moved. This document is the plan; the
migration steps below are each independently shippable.

---

## 1. What the codebase is today

One Express application, two auxiliary runtimes, and a browser client.

| Path | Lines | What it does |
| --- | --- | --- |
| `web_dashboard/server.js` | 2,105 | everything: security headers, rate limiting, schema, auth, OAuth, scanning, reports, pages, 404 |
| `web_dashboard/lib/` | 684 | `mailer`, `report-email`, `secret-hash`, `sql`, `ssrf` — already cohesive |
| `web_dashboard/middleware/auth.js` | 133 | bearer-token guard |
| `web_dashboard/content/seo.js` | 255 | per-route metadata, help articles, JSON-LD builders |
| `web_dashboard/scanner/deep-scan.js` | 348 | crawl + safe active probes |
| `public/js/` | 3,419 | `dashboard`, `login`, `mascot-engine`, `topology-tree`, `ui-actions` |
| `api/scanner.go` | 258 | Vercel Go function: passive header scan |
| `pkg/scanner/` | 975 | Go scanner core: engine + IDN homograph checks |
| `cmd/triscout/main.go` | — | CLI entrypoint |
| `go_scanner/` | 191 | separate CLI binary (port scanner), built by CI |
| `api/processor.py` | 334 | Vercel Python function: risk grading |
| `scripts/` | — | sitemap generator, IndexNow submitter |
| `test/` | — | node:test suites: driver, deep-scan, oauth, salted-hash, sql-injection, ssrf, telegram |

### The problem, stated plainly

`server.js` is a **composition root that also contains the application**. Thirteen
numbered sections live in one module, so:

- a change to CSP touches the same file as a change to password reset;
- route handlers cannot be imported in isolation, so they are tested through a
  live server or not at all;
- the file is the merge-conflict surface for every feature at once;
- reading order is load order, so middleware sequence is implicit and fragile.

Everything else in the repo is already reasonably modular. This plan is mostly
about finishing that job in one file.

---

## 2. Target layout

Top-level paths stay where they are (`web_dashboard/`, `public/`, `api/`,
`pkg/`, `scripts/`, `test/`). Only the inside of `web_dashboard/` changes.

```
web_dashboard/
  server.js                  ~120 lines — composition root only
  app/
    security.js              CSP, headers, locked-origin CORS          (from §0)
    rate-limit.js            token bucket + shared DB limiter          (from §2)
    errors.js                404 page, JSON error shape, global handler (from §13)
  db/
    index.js                 the single neon client + `sql` export
    schema.js                ensureUsersTable, indexes, cleanup        (from §3)
    rls.js                   runRlsBatch, set_config wrapper           (from §3)
  routes/
    pages.js                 /, /dashboard…, /privacy, /terms, /help  (from §1, §7)
    auth.js                  register, login, OTP verify, reset        (from §4, §5, §6)
    oauth.js                 GitHub start + callback                   (from §11)
    scan.js                  scan-headers, deep-scan, scan-history     (from §8, §9)
    reports.js               send-report                               (from §10)
    account.js               delete account                            (from §12)
    health.js                /health, /api/health
  services/
    otp.js                   generate, hash, verify, claim             (from §3, §5)
    tokens.js                sign/verify JWT, provider claims          (from middleware/auth.js)
  lib/                       unchanged: ssrf, secret-hash, sql, mailer, report-email
  content/                   unchanged: seo.js
  scanner/                   unchanged: deep-scan.js
  middleware/auth.js         re-exports requireHTTPAuth from services/tokens
  views/index.html           unchanged
```

`public/` stays flat. It is served by `express.static` and referenced by
absolute paths with `?v=` cache-busting, so moving it would break every page for
no structural gain.

---

## 3. Dependency rules

```
server.js  ──>  routes/*  ──>  services/*  ──>  db/*  ──>  lib/*
     │              │
     └──────────────┴────>  app/* (middleware, mounted before routes)
```

- **`lib/` imports nothing from `routes/`, `services/` or `db/`.** It is pure.
- **One database client.** `db/index.js` owns `neon(DATABASE_URL)` and exports
  `sql`. Nothing else calls `neon()`.
- **No route imports another route.** Shared behaviour goes down to `services/`.
- **`content/` is data.** It may be imported by routes but never imports them.
- **`app/security.js` runs before every route**; `app/errors.js` after all of them.

These rules are checkable, and §6 adds a test for the most important one.

---

## 4. Where each section of `server.js` goes

| Current section | Lines | Destination |
| --- | --- | --- |
| §0 security headers, CSP, CORS | 159–235 | `app/security.js` |
| §1 GEO content negotiation, static pages | 236–415 | `routes/pages.js` |
| §2 rate limiters | 416–522 | `app/rate-limit.js` |
| §3 schema, RLS, OTP helpers | 523–792 | `db/schema.js`, `db/rls.js`, `services/otp.js` |
| §4 registration | 793–959 | `routes/auth.js` |
| §5 sign-in + 2FA | 960–1166 | `routes/auth.js` |
| §6 forgot / reset | 1167–1341 | `routes/auth.js` |
| §7 dashboard and public views | 1342–1482 | `routes/pages.js` |
| §8 passive scanner | 1483–1718 | `routes/scan.js` (engine stays inline or moves to `scanner/passive.js`) |
| §9 scan history | 1719–1823 | `routes/scan.js` |
| §10 email report | 1824–1878 | `routes/reports.js` |
| §11 GitHub OAuth | 1879–2019 | `routes/oauth.js` |
| §12 account deletion | 2040–2062 | `routes/account.js` |
| §13 404 + error handler | 2063–2105 | `app/errors.js` |

---

## 5. Middleware order — the thing that must not change

Express runs in mount order, and several behaviours depend on it:

1. `app/security.js` — headers, CSP, locked-origin check, then `OPTIONS` short-circuit
2. `express.json({ limit })`
3. `app/rate-limit.js` — only mounts what each route needs; keep the per-route calls
4. `express.static(public, { index: false })` — **before** page routes, so
   `/logo.svg` never reaches a handler
5. `routes/pages.js` — `/`, `/privacy`, `/terms`, `/help`
6. `routes/auth.js`, `routes/oauth.js`, `routes/scan.js`, `routes/reports.js`, `routes/account.js`, `routes/health.js`
7. `routes/pages.js` dashboard routes (`/dashboard`, `/reports`, `/cli`, `/about`, `/project`, `/profile`)
8. `app/errors.js` — 404 then the global error handler, last

The static mount sitting between the API routes and the page routes is easy to
get wrong in a refactor: `/favicon.ico` and `/logo.svg` must keep resolving
without auth, and `/dashboard` must keep rendering HTML.

---

## 6. Migration plan

Each step is a separate PR, independently revertable, tests green before merge.

**Step 1 — `db/`.** Move `neon()` creation, `ensureUsersTable`,
`ensureDatabaseIndexesAndCleanup` and `runRlsBatch` out. `server.js` keeps
`require('./db')`. No behaviour change; the risk is a second client instance, so
assert `db/index.js` is the only caller of `neon()`.

**Step 2 — `app/security.js` + `app/rate-limit.js`.** Pure code motion. Verify
with a header snapshot test (`X-Frame-Options`, `COOP`, CSP string, HSTS absent
over http) taken before and after.

**Step 3 — `services/otp.js` + `services/tokens.js`.** The OTP helpers and JWT
signing are already pure; this makes them importable in tests.

**Step 4 — routes, one file at a time,** in this order: `pages` → `auth` →
`oauth` → `scan` → `reports` → `account` → `health`. After each, hit the moved
endpoints with the existing tests plus a smoke request.

**Step 5 — `server.js` becomes the composition root.** Target: under 150 lines —
create app, mount in the order above, export app, guarded `listen`.

**Step 6 — a route-table test.** Assert every documented endpoint is mounted and
answers with the expected status for an unauthenticated request. This is the test
that makes the split safe: it fails if a router is forgotten during a move.

**Step 7 — README and this document** updated to match reality.

---

## 7. Risks

| Risk | Why it bites | Mitigation |
| --- | --- | --- |
| Middleware order drift | `/dashboard` 404s, or static assets hit auth | route-table test + header snapshot |
| Two database clients | two pools, doubled connections, RLS state lost | single `db/index.js`; grep for `neon(` in review |
| Circular imports | `db` needs `lib/ssrf`, `routes` need `db` | dependency rules in §3, enforced in review |
| Vercel single-function build | `vercel.json` builds one function from `server.js` | keep `server.js` as the entry; do not split into per-route functions |
| Lost `?v=` cache-busting | users keep an old `dashboard.js` for a day | bump the version on any client file change |
| Behaviour change hidden in a "move" | hardest class of bug to find | no logic edits in movement PRs |

---

## 8. Non-goals

- **Not** splitting the Go and Python runtimes into separate services. They are
  three Vercel functions today and that is the right size for this workload.
- **Not** moving `public/`. Flat, absolute, versioned — moving it buys nothing.
- **Not** adding a framework, a queue or a cache. The bottleneck is not
  throughput.
- **Not** deleting `go_scanner/` or `python_processor/` in this plan. Neither is
  referenced by `vercel.json` (`api/scanner.go` and `api/processor.py` are), so
  they are candidates for removal — but confirm first: `go_scanner/` is built by
  CI as a separate port-scanner binary.

---

## 9. Definition of done

- `server.js` under 150 lines and contains no route handler
- every route file imports only from `services/`, `db/`, `lib/`, `content/`
- the route-table test covers all 24 endpoints
- `npm test` green, and the same suite green after each migration step
- README's architecture map matches the tree
