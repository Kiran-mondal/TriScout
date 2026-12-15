# TriScout

Passive and safe-active security scanning for sites you own — a web console, a
CLI, and a report you can send to a client.

TriScout reads what a server already sends back (headers, TLS, DNS, page source),
adds a small set of **read-only** probes on request, and turns the result into a
0–100 posture grade with a plain-English fix for every finding and a note saying
who can fix it — your host, your platform, or your code.

> Only scan systems you own or have written permission to assess. The scanner
> refuses private, loopback and link-local addresses, and never sends a payload
> that writes, brute-forces or floods.

---

## What it does

- **Passive audit** — HSTS, CSP, X-Frame-Options, nosniff, Referrer-Policy,
  Permissions-Policy, cookie flags, TLS certificate, DNS records, server
  fingerprint, mixed content, leaked keys in the page source.
- **Deep scan** (opt-in) — crawls up to 8 pages and sends safe probes: exposed
  `.env` / `.git` / `.DS_Store` / `wp-config` backups, wildcard CORS, advertised
  HTTP methods, reflected input, open redirect, stack traces, directory listing,
  `security.txt`, HTTP→HTTPS redirect.
- **Platform-aware advice** — detects Wix, Squarespace, Shopify, Webflow,
  WordPress, Express, nginx and Cloudflare, because on a builder you often cannot
  set a header yourself.
- **Reports** — PDF, JSON, CSV, or a formatted HTML email.
- **CLI** — `npx @kiran-mondal/triscout example.com`.
- **Guides** — six answer-first articles at `/help`, plus `/llms.txt` for AI tools.

---

# Part 1 — Running it (operators)

## Quick start

```bash
git clone https://github.com/Kiran-mondal/TriScout.git
cd TriScout
npm install
cp .env.example .env      # then fill in the values in the table below
npm start                 # http://localhost:3000
```

Node 20 or newer. No database is required to browse the UI, but **sign-in,
scan history and reports need `DATABASE_URL`** — a Neon Postgres connection
string. Tables, indexes and row-level-security policies are created on first
boot.

## Environment variables

| Variable | Required | What it does |
| --- | --- | --- |
| `DATABASE_URL` | for auth and history | Neon Postgres connection string |
| `JWT_SECRET` | yes in production | 32+ characters; the server refuses to start with a short secret in production and warns in development |
| `USERNAME_PEPPER` | recommended | Pepper for the username blind index. **Set once, before the first deploy** — changing it later means recomputing every `username_lookup` or nobody can sign in |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | for email | OTP delivery and report emails. Without these, sign-in returns 503 rather than pretending to send |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | for GitHub sign-in | Without them `/api/auth/github` answers 503 |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | development only | A password-only sign-in that works **only when SMTP is not configured**. It is disabled in production so 2FA cannot be bypassed |
| `NODE_ENV`, `VERCEL_ENV` | no | Set by the platform; `production` tightens HSTS and secret checks |

## Deploying to Vercel

`vercel.json` builds three functions from one repo: the Node app, the Go scanner
and the Python processor. Two settings worth pinning:

```json
"engines": { "node": "20.x" }
```

and a `.python-version` file containing `3.12`. Without them Vercel upgrades the
runtime when it changes its default, which can break the build with no change
from you.

## First-run checklist

1. Set the environment variables above, then deploy.
2. Open `/api/health` — `{"status":"ok"}` means the database is reachable.
3. Register an operator account and sign in; the emailed code is the second factor.
4. In Google Search Console: add the property, submit `/sitemap.xml`, request
   indexing for the home page. Then "Import from Google Search Console" in Bing.
5. After each deploy: `npm run indexnow` to tell Bing about changed URLs.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Authentication service unavailable." | the database step threw; the browser message is deliberately generic | check `/api/health`; the function log line `LOGIN_AUTH_DB_FAILED` carries the Postgres code and message |
| "Continue with GitHub" does nothing | an old cached `login.js` that cancels the click, or a CSP-blocked inline script | hard-reload (Ctrl+F5); `/api/auth/github` returning 503 means the OAuth env vars are missing |
| Sign-in says the email service is unavailable | SMTP is not configured, or the relay rejected the login | check the `SMTP_*` variables and the `SMTP_*` log events |
| A deploy changed nothing in the browser | static assets were cached | every asset carries `?v=`; bump it when a client file changes |
| `cache: MISS` on every asset | `vercel.json` routes `/js/*` and `/css/*` through the function | known; see the architecture doc for the CDN plan |

---

# Part 2 — Working on it (developers)

## Repository map

```
web_dashboard/
  server.js              Express app: middleware order, routes, listen guard
  lib/                   pure helpers: ssrf, secret-hash, sql, mailer, report-email
  middleware/auth.js     bearer-token guard
  content/seo.js         per-route metadata, help articles, JSON-LD
  scanner/deep-scan.js   crawl + safe active probes
  views/index.html       the dashboard page
public/                  sign-in page, CSS, browser modules (dashboard, login,
                         topology-tree, mascot-engine, ui-actions)
api/scanner.go           Vercel Go function: passive scan
api/processor.py         Vercel Python function: risk grading
pkg/scanner/             Go scanner core (engine + IDN homograph checks)
cmd/triscout/            CLI entrypoint
go_scanner/              separate CLI binary: port scanner (built by CI)
scripts/                 build:sitemap, indexnow
test/                    node:test suites
docs/                    architecture.md, keyword-map.md
```

`web_dashboard/server.js` is currently ~2,100 lines doing thirteen jobs. The
target split — `app/`, `db/`, `routes/`, `services/` — is written up in
[docs/architecture.md](docs/architecture.md), including the migration order and
the middleware sequence that must not change.

## Adding an endpoint

1. Add the handler in the matching `routes/*` module (or `server.js` until the
   split lands).
2. Put the guard first: `requireHTTPAuth` for anything user-specific.
3. Rate-limit anything that costs money or reaches the network:
   `await consumeRateLimit(bucket, key, capacity, windowMs)`.
4. Validate input with `cleanInput` — and with `cleanReportText` when the value
   legitimately contains newlines, because `cleanInput` strips them.
5. Bind values; never build SQL by concatenation. Use the tagged template, or
   `bindStatement(sql, TEXT, values)` when the statement should be a constant.
6. Add a row to the route table test.

## Adding a security check

`web_dashboard/scanner/deep-scan.js` — one `check(name, category, status, detail,
fix, whoCanFix, platformHint)` call per finding. Statuses are `CRITICAL`,
`MISSING`, `WARNING`, `NOTICE`, `SECURE`; each carries a penalty that feeds the
grade. Active probes must stay **read-only**: one request, `GET`/`HEAD`/`OPTIONS`,
a unique canary instead of a payload.

## Testing

```bash
npm test                 # node --test — every suite under test/
npm run build:sitemap    # regenerate public/sitemap.xml
npm run indexnow         # submit changed URLs to Bing/Yandex
```

Suites cover the real Neon driver, SSRF guard, deep scan against an insecure
fixture, salted hashing, SQL parameterisation, the Telegram integration and the
GitHub sign-in path. The driver test exists because a stubbed driver once hid a
real incompatibility — prefer testing against the real thing where it is cheap.

## Conventions

- **No inline `<script>`.** The CSP has no `unsafe-inline`; handlers use
  `data-action` and delegated listeners in `public/js/ui-actions.js`.
- **Escape on output.** `escapeHtml` on the server, `escapeHtml` in
  `dashboard.js`. Findings come from a scanned site, so treat them as hostile.
- **One SSRF guard.** `lib/ssrf.js` — never resolve a target yourself.
- **Salted hashing.** `lib/secret-hash.js` for any stored secret; lookups go
  through a blind index because a salted hash cannot be queried.
- **Cache-bust client files.** Change `?v=` in the HTML when you edit `public/js`.
- **No logic inside a file move.** Keep refactors and behaviour changes separate.

---

## Licence and security

MIT — see [LICENSE](LICENSE). For reporting a vulnerability, see
[SECURITY.md](SECURITY.md). Never scan a system you do not own or have written
permission to assess.
