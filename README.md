<p align="center">
  <img src="public/logo.svg" width="88" height="88" alt="TriScout" />
</p>

# TriScout

A security scanner for people who just shipped a website and want to know what
is exposed — a web console, a CLI, and a report you can hand to a client.

![TriScout console](docs/images/dashboard.png)

TriScout reads what your server already sends back — headers, TLS, DNS, page
source — adds a small set of **read-only** probes on request, and turns the
result into a 0–100 posture grade with a plain-English fix for each finding and
a note on who can fix it: your host, your platform, or your code.

> Only scan systems you own or have written permission to assess. The scanner
> refuses private, loopback and link-local addresses and never sends a payload
> that writes, brute-forces or floods.

---

## What a scan returns

Real output from the deep scanner, run against a deliberately weak local
fixture — no headers, no HTTPS, an exposed `.env`, mixed content:

```
score 3/100 · 19 checks
```

| Status | Category | Finding |
| --- | --- | --- |
| CRITICAL | Headers | Content-Security-Policy missing |
| CRITICAL | Transport | No HTTP → HTTPS redirect |
| CRITICAL | Exposure | Exposed `.env` file readable |
| MISSING | Headers | HSTS not sent |
| MISSING | Headers | Clickjacking protection (X-Frame-Options / frame-ancestors) |
| MISSING | Headers | MIME sniffing not blocked |
| WARNING | Content | Mixed content: an `http://` resource on an `https://` page |
| NOTICE | Fingerprint | Server version disclosed |
| NOTICE | Disclosure | No `security.txt` |
| NOTICE | Crawlability | `robots.txt` and `sitemap.xml` absent |
| SECURE | CORS | No wildcard origin, credentials not exposed |
| SECURE | Errors | Error pages leak no stack trace |
| SECURE | Exposure | Directory listing disabled |
| SECURE | Redirect | No open redirect |

Each finding carries a fix written for the platform it detected — Wix,
Squarespace, Shopify, Webflow, WordPress, Express, nginx or Cloudflare — because
on a builder you often cannot set a header yourself.

## The report

Findings go out as PDF, JSON, CSV, or as an HTML email built to survive a mail
client:

![Report email](docs/images/report-email.png)

---

## The console

| Sign in | Account & System |
| --- | --- |
| ![Sign in](docs/images/login.png) | ![Profile](docs/images/profile.png) |

Sign-in is two-factor: a passkey plus a code by email. Sessions are JWT bearer
tokens, and every operator row is scoped by Postgres row-level security, so a
scan history is only ever readable by the account that made it.

---

## Quick start

```bash
git clone https://github.com/Kiran-mondal/TriScout.git
cd TriScout
npm install
cp .env.example .env      # fill in DATABASE_URL and JWT_SECRET at minimum
npm start                 # http://localhost:3000      → landing page
                          # http://localhost:3000/login → sign in
```

`/` is the public landing page; the console and every authenticated route live
behind `/login`.

Node 20 or newer. No database is needed to browse the UI, but **sign-in, scan
history and reports need `DATABASE_URL`** — a Neon Postgres connection string.
Tables, indexes and RLS policies are created on first boot.

### Environment

| Variable | Required | What it does |
| --- | --- | --- |
| `DATABASE_URL` | for auth and history | Neon Postgres connection string |
| `JWT_SECRET` | yes in production | 32+ characters; the server refuses to boot without it |
| `USERNAME_PEPPER` | recommended | Pepper for the username blind index — set once, before the first deploy |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `SMTP_FROM` | for email | OTP delivery and report emails |
| `GITHUB_CLIENT_ID` `GITHUB_CLIENT_SECRET` | for GitHub sign-in | `/api/auth/github` answers 503 without them |
| `ADMIN_USERNAME` `ADMIN_PASSWORD` | development only | Password-only sign-in, disabled in production so 2FA cannot be bypassed |

### Deploying

`vercel.json` builds three functions from one repo: the Node app, the Go scanner
and the Python processor. Pin both runtimes or Vercel upgrades them under you:

```json
"engines": { "node": "20.x" }
```

and a `.python-version` file containing `3.12`.

---

## How it works

```
browser ──> Node gateway (Express)  ──> Go scanner   (headers, TLS, DNS, IDN)
                    │                   Python processor (risk grading)
                    ├──> Neon Postgres  (users, scans, RLS per operator)
                    └──> SMTP           (OTP, report emails)
```

The gateway owns auth, sessions, rate limits and the SSRF guard. The Go function
does the network work; the Python function grades what it found. Every active
probe is `GET`/`HEAD`/`OPTIONS` only, with a unique canary instead of a payload.

## Development

```bash
npm test                 # node --test — every suite under test/
npm run build:css        # compile Tailwind into public/css/tailwind.css
npm run build:sitemap    # regenerate public/sitemap.xml
```

Two build outputs are committed, because the deploy has no build step: the
compiled stylesheet and the sitemap. Change a Tailwind class in any template and
`npm run build:css` has to run, or the class simply will not exist in the CSS.
Both are checked in CI, so a forgotten run fails the build rather than shipping a
broken layout.

The architecture plan — target module layout, dependency rules and the migration
order — is in [docs/architecture.md](docs/architecture.md).

Two conventions worth knowing before you touch the code: the CSP has no
`unsafe-inline`, so handlers use `data-action` with delegated listeners; and
stored secrets are salted scrypt hashes with a peppered blind index for lookup,
because a salted hash cannot be queried.

## Licence

MIT — see [LICENSE](LICENSE). Report vulnerabilities per [SECURITY.md](SECURITY.md).
