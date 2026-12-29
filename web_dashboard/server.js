const express = require('express');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const axios = require('axios');
const { neon } = require('@neondatabase/serverless');
require('dotenv').config();

const dns = require('dns');
const http = require('http');
const https = require('https');

const { requireHTTPAuth, signAuthToken, JWT_SECRET, getEnv } = require('./middleware/auth.js');
const { isMailerConfigured, normalizeSmtpConfig, sendTriScoutEmail } = require('./lib/mailer.js');
const { bindStatement } = require('./lib/sql.js');
const { summariseFindings } = require('./lib/scan-log.js');
const { diffScan } = require('./lib/scan-diff.js');
const { hashSecret, verifySecret, blindIndex } = require('./lib/secret-hash.js');

// Pepper for the username blind index. Keep it separate from JWT_SECRET so the
// signing key can be rotated without invalidating every lookup — but set it
// once, before the first deploy: changing it later means recomputing every
// username_lookup or nobody can sign in.
const USERNAME_PEPPER = getEnv('USERNAME_PEPPER') || JWT_SECRET;
const { buildReportEmail } = require('./lib/report-email.js');
const SEO = require('./content/seo.js');
const { deepScan } = require('./scanner/deep-scan.js');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const DATABASE_URL = getEnv('DATABASE_URL');
const GITHUB_CLIENT_ID = getEnv('GITHUB_CLIENT_ID');
const GITHUB_CLIENT_SECRET = getEnv('GITHUB_CLIENT_SECRET');
const ADMIN_USER = getEnv('ADMIN_USERNAME');
const ADMIN_PASS = getEnv('ADMIN_PASSWORD');

const sql = DATABASE_URL
    ? neon(DATABASE_URL)
    : Object.assign(
        async () => { throw new Error('Database URL not configured'); },
        { transaction: async () => { throw new Error('Database URL not configured'); } }
    );

// Module-level compiled regexes
const secretRegex = /(?:AIza[0-9A-Za-z\-_]{35}|sk-(?:proj-)?[a-zA-Z0-9\-_]{32,}|gh[pousr]_[A-Za-z0-9_]{36,255}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9a-zA-Z\-]{10,48}|sk_live_[0-9a-zA-Z]{24,}|-----BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY-----)/g;
const errorLeakRegex = /(?:ReferenceError|TypeError|SyntaxError|RangeError):\s+[^\n]+|at\s+[A-Za-z0-9_$.]+\s+\([^)]+:\d+:\d+\)|(?:SQL syntax.*MySQL|Warning.*mysql_|PostgreSQL.*ERROR|ORA-\d{5}|SQLite\/JDBCDriver|ROLLBACK\s+FAILED|Deadlock\s+found)/i;
const debugLogLeakRegex = /(?:console\.debug\(|DEBUG_LOG|\[TRACE\]|webpack:\/\/|sourceMappingURL=.*\.map)/i;
const titleRegex = /<title[^>]*>([^<]+)<\/title>/i;
const scriptRegex = /<script\b/gi;
const formRegex = /<form\b/gi;
const insecureFormRegex = /<form[^>]+action=["']http:\/\/[^"']+["']/i;
const unsafeInlineRegex = /\bon(?:error|load|mouseover|focus)\s*=\s*["'][^"']*javascript:/i;
const usernameRegex = /^[a-zA-Z0-9_-]{3,30}$/;
const emailRegex = /^[^\s@,;<>()[\]\\]+@[^\s@,;<>()[\]\\]+\.[^\s@,;<>()[\]\\]{2,}$/;
const otpRegex = /^\d{6}$/;

// ============================================================================
// Avatar upload. Needs a larger body than the global 100kb parser allows, so it
// mounts its own parser ahead of it. Stored as a data URL in users.avatar_url,
// which keeps it RLS-scoped with the rest of the operator record and needs no
// object storage. PNG, JPEG or WebP only, 512 KB decoded, magic bytes checked.
// ============================================================================
const AVATAR_MAX_BYTES = 512 * 1024;
const AVATAR_BUCKETS = new Map();

app.post('/api/profile/avatar', requireHTTPAuth, express.json({ limit: '1mb' }), async (req, res) => {
    const operator = cleanInput(req.user && req.user.user, 100);
    if (!operator) return res.status(401).json({ success: false, error: 'Not signed in.' });

    const rate = await consumeRateLimit(AVATAR_BUCKETS, `avatar:${operator}`, 10, 60000);
    if (!rate.allowed) {
        return res.status(429).json({ success: false, error: `Too many uploads. Wait ${rate.waitSec}s.` });
    }

    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image || ''));
    if (!match) {
        return res.status(400).json({ success: false, error: 'Upload a PNG, JPEG or WebP image.' });
    }

    const kind = match[1];
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length) {
        return res.status(400).json({ success: false, error: 'That image is empty.' });
    }
    if (bytes.length > AVATAR_MAX_BYTES) {
        return res.status(413).json({ success: false, error: 'Image must be 512 KB or smaller.' });
    }

    // Trust the bytes, not the label: a renamed SVG would otherwise sail through.
    const isPng = kind === 'png' && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = kind === 'jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8;
    const isWebp = kind === 'webp' && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
        && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
    if (!isPng && !isJpeg && !isWebp) {
        return res.status(400).json({ success: false, error: 'That file is not a valid PNG, JPEG or WebP image.' });
    }

    const dataUrl = `data:image/${kind};base64,${bytes.toString('base64')}`;

    try {
        await ensureDatabaseIndexesAndCleanup();
        await runRlsBatch(operator, () => [
            sql`UPDATE users SET avatar_url = ${dataUrl}
                WHERE username_lookup = ${blindIndex(operator, USERNAME_PEPPER)}`
        ]);
        // Re-issue the session so the new avatar travels with the token.
        const token = signAuthToken({
            user: req.user.user,
            avatar: dataUrl,
            provider: req.user.provider || 'registered'
        });
        logFlow('INFO', 'AVATAR_UPDATED', { operator, bytes: bytes.length, kind });
        return res.json({ success: true, avatar: dataUrl, token });
    } catch (err) {
        logFlow('ERROR', 'AVATAR_UPDATE_FAILED', { operator, message: err.message });
        return res.status(500).json({ success: false, error: 'Could not save the image. Try again.' });
    }
});

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

function logFlow(level, event, meta = {}) {
    console.log(JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...meta }));
}

function cleanInput(val, maxLen = 2048) {
    if (typeof val !== 'string') return '';
    return val.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}

// Report text keeps its line breaks: cleanInput() strips every control
// character including \n, which turned the emailed report into one paragraph.
function cleanReportText(val, maxLen = 25000) {
    if (typeof val !== 'string') return '';
    return val
        .replace(/\r\n?/g, '\n')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .slice(0, maxLen)
        .trim();
}

function escapeHtml(val) {
    return String(val || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeEqualStrings(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const hashA = crypto.createHash('sha256').update(a).digest();
    const hashB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function getClientIp(req) {
    const raw = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    return String(raw).slice(0, 64);
}

function parseCookies(req) {
    const header = req.headers && req.headers.cookie;
    const out = {};
    if (typeof header !== 'string' || !header) return out;
    header.split(';').forEach((pair) => {
        const idx = pair.indexOf('=');
        if (idx === -1) return;
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (k) {
            try {
                out[k] = decodeURIComponent(v);
            } catch (e) {
                out[k] = v;
            }
        }
    });
    return out;
}

function buildOtpEmailHtml(username, title, otp) {
    const safeUser = escapeHtml(username || 'Operator');
    const safeTitle = escapeHtml(title);
    const safeOtp = escapeHtml(otp);

    // Same language as the site: black field, hairline rules, one heavy
    // grotesque, mono for the code, green used once. Tables and inline styles
    // only - mail clients have no stylesheet and no flexbox.
    return `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#0b0d10;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b0d10;">
    <tr>
      <td style="padding:40px 20px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;">

          <tr>
            <td style="padding-bottom:22px;border-bottom:1px solid rgba(232,237,242,0.14);">
              <span style="font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#e8edf2;">
                <span style="display:inline-block;width:8px;height:8px;background:#39ff88;border-radius:50%;margin-right:9px;vertical-align:middle;"></span>TriScout
              </span>
              <span style="font-family:ui-monospace,Menlo,monospace;font-size:10px;letter-spacing:0.12em;text-transform:uppercase;color:#6b7482;margin-left:10px;">${safeTitle}</span>
            </td>
          </tr>

          <tr>
            <td style="padding:34px 0 0;">
              <p style="margin:0 0 10px;font-family:ui-monospace,Menlo,monospace;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#6b7482;">One-time code</p>
              <h1 style="margin:0 0 26px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:34px;line-height:1.05;letter-spacing:-0.035em;font-weight:700;color:#e8edf2;">
                Hello Operator ${safeUser}
              </h1>
              <p style="margin:0 0 26px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#9aa4b2;">
                Enter this code to continue. It works once and expires in 10 minutes.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:0 0 26px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid rgba(232,237,242,0.14);">
                <tr>
                  <td align="center" style="padding:26px 12px;font-family:ui-monospace,Menlo,monospace;font-size:38px;font-weight:700;letter-spacing:0.22em;color:#e8edf2;">
                    ${safeOtp}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:0 0 30px;">
              <p style="margin:0;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.6;color:#6b7482;">
                Five attempts allowed. If you did not ask for this, ignore the message - the code cannot be used without your password.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding-top:18px;border-top:1px solid rgba(232,237,242,0.14);font-family:ui-monospace,Menlo,monospace;font-size:10px;letter-spacing:0.1em;text-transform:uppercase;color:#6b7482;">
              TriScout v2.4 &middot; <a href="https://triscout.quarry.dpdns.org" style="color:#9aa4b2;text-decoration:none;">triscout.quarry.dpdns.org</a>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ============================================================================
// 0. Global Security Headers, CSP & Locked Origin Guardrails
// ============================================================================
const ALLOWED_ORIGINS = new Set([
    'https://triscout.quarry.dpdns.org',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
]);

const ALLOWED_OAUTH_HOSTS = new Set([
    'triscout.quarry.dpdns.org',
    'localhost:3000',
    '127.0.0.1:3000'
]);

const CSP_POLICY = [
    "default-src 'self'",
    "script-src 'self' https://telegram.org https://www.googletagmanager.com https://www.clarity.ms",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: https://github.com https://avatars.githubusercontent.com https://www.googletagmanager.com",
    "connect-src 'self' https://dns.google https://www.google-analytics.com https://www.googletagmanager.com https://www.clarity.ms https://*.clarity.ms https://c.bing.com",
    "frame-ancestors 'self' https://noval-network.vercel.app https://web.telegram.org https://*.telegram.org",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
].join('; ');

const IS_PRODUCTION = getEnv('NODE_ENV') === 'production' || getEnv('VERCEL_ENV') === 'production';

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CSP_POLICY);

    // Isolation headers: CSP frame-ancestors covers modern browsers, these cover
    // older ones and embedded webviews. COEP is deliberately not set — it would
    // block the Google Fonts and avatar images the UI loads.
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    // HSTS only over TLS: browsers ignore it on http, and sending it from a local
    // run can pin a developer's own host. Preload stays an explicit production choice.
    if (IS_PRODUCTION || req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
    }

    const origin = req.headers.origin;
    // Same-origin is allowed, but only when Host is one we recognise: taking it
    // straight from the header let an attacker-chosen Host reflect into the CORS
    // decision. Preview deployments stay covered by the .vercel.app suffix.
    const rawHost = String(req.headers.host || '').toLowerCase();
    const trustedHost = ALLOWED_OAUTH_HOSTS.has(rawHost) || rawHost.endsWith('.vercel.app');
    const hostOrigin = trustedHost ? `https://${rawHost}` : '';

    if (origin) {
        if (ALLOWED_ORIGINS.has(origin) || (hostOrigin && origin === hostOrigin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        } else if (req.path.startsWith('/api/')) {
            logFlow('WARN', 'LOCKED_ORIGIN_BLOCKED', { origin, path: req.path });
            return res.status(403).json({ success: false, error: 'Locked Origin Policy: Cross-origin request denied.' });
        }
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

// ============================================================================
// 1. GEO Content Negotiation (Accept: text/markdown + Vary: Accept) & Static Pages
// ============================================================================
const authHtmlPath = path.join(__dirname, '../public/index.html');
const AUTH_HTML_CONTENT = fs.readFileSync(authHtmlPath, 'utf8');

// The public landing page. Sign-in moved to /login, so a stranger arriving at
// the root sees what the tool does before being asked for credentials.
const LANDING_HTML_CONTENT = fs.readFileSync(
    path.join(__dirname, 'views', 'landing.html'),
    'utf8'
);

// One page, not two. The sign-in card keeps living in public/index.html - it is
// the source for its own markup, styles and handlers - and is mounted into the
// landing page once, here, instead of being served at a second URL.
function composeSinglePage(landing, auth) {
    const styleBlocks = (auth.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n');
    const bodyMatch = auth.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    const authBody = bodyMatch ? bodyMatch[1] : '';

    return landing
        .replace('<!-- AUTH_MOUNT -->', authBody)
        .replace('</head>', styleBlocks + '\n</head>');
}

const SINGLE_PAGE_HTML = composeSinglePage(LANDING_HTML_CONTENT, AUTH_HTML_CONTENT);

const dashboardHtmlPath = path.join(__dirname, 'views', 'index.html');
const DASHBOARD_HTML_CONTENT = fs.readFileSync(dashboardHtmlPath, 'utf8');

const llmsTxtPath = path.join(__dirname, '../public/llms.txt');
let LLMS_TXT_CONTENT = `# TriScout v2.4 TAC-OPS\n\n> On-demand ethical passive cybersecurity reconnaissance console and global NPM CLI toolkit.\n\n- Console: https://triscout.quarry.dpdns.org/\n- Dashboard: https://triscout.quarry.dpdns.org/dashboard\n- CLI: npx @kiran-mondal/triscout\n`;
try {
    LLMS_TXT_CONTENT = fs.readFileSync(llmsTxtPath, 'utf8');
} catch (e) {}

const ROUTE_MARKDOWN_MAP = {
    '/': `# TriScout v2.4 TAC-OPS — Ethical Passive Reconnaissance & Security Posture Console\n\nOn-demand passive cybersecurity reconnaissance dashboard and CLI tool for auditing HTTP security headers, DNS topology, and source leaks.\n\n- **Console URL:** https://triscout.quarry.dpdns.org/\n- **CLI Package:** \`npx @kiran-mondal/triscout\`\n- **Authentication:** Operator Sign-In with 2FA Email OTP or GitHub OAuth\n- **Security Controls:** Neon PostgreSQL Row-Level Security (RLS), Token Bucket rate limiting, and SSRF guardrails\n`,
    '/login': `# TriScout Operator Sign-In\n\nAuthenticate via operator credentials (with 2FA Email OTP) or GitHub OAuth at https://triscout.quarry.dpdns.org/.\n`,
    '/dashboard': `# TriScout Command Center & Passive Recon Scanner HUD\n\nInteractive synchronized target tree topology HUD and on-demand 12-point passive security scanner.\n\n- Evaluates HSTS, CSP, X-Frame-Options, MIME sniffing, cookie flags, CORS, and source/credential leaks.\n- Live Console: https://triscout.quarry.dpdns.org/dashboard\n`,
    '/reports': `# TriScout Security Reports & Export\n\nGenerate security posture grades (0-100) and export findings as PDF, JSON, CSV, or email via transactional SMTP relay.\n\n- URL: https://triscout.quarry.dpdns.org/reports\n`,
    '/cli': `# TriScout CLI Edition\n\nRun passive security header and leak checks directly from your terminal or CI/CD pipeline:\n\n\`\`\`bash\nnpm install -g @kiran-mondal/triscout\ntriscout example.com\n\`\`\`\n`,
    '/about': `# TriScout System Architecture\n\n- **Engine Build:** TriScout v2.4 TAC-OPS (On-Demand Zero-Preload)\n- **Core Stack:** Node.js, Express, Axios, Neon Serverless PostgreSQL (RLS)\n- **Capabilities:** HTTP Header Audit, Source Leak Regex, Google DoH DNS, SSRF Guardrail\n- **Maintainer:** Kiran Mondal (https://github.com/Kiran-mondal)\n`,
    '/project': `# Kiran Mondal — Projects & Portfolio\n\n- **TriScout:** https://triscout.quarry.dpdns.org\n- **Password Guard:** https://passwordguard.quarry.dpdns.org\n- **ZenDrift:** https://zendrift.quarry.dpdns.org\n- **Omlang:** https://omlang.quarry.dpdns.org\n- **Chaturanga:** https://chaturanga.quarry.dpdns.org\n- **Pachisi:** https://pachisi.quarry.dpdns.org\n`,
    '/privacy': `# TriScout Privacy Policy\n\n- **Data Collected:** Operator username, email address, salted scrypt password hash, and authorized target scan logs.\n- **Isolation:** Multi-tenant Neon PostgreSQL Row-Level Security (RLS) isolates each operator's records.\n- **Third-Party Services:** Transactional SMTP relay (for OTP and user-requested reports), GitHub OAuth (optional sign-in), Google DoH DNS, and Google Tag Manager.\n- **Data Deletion:** Operators can permanently delete their account and all associated scan logs anytime via Account & System -> Delete Account Data (\`POST /api/account/delete\`).\n`,
    '/terms': `# TriScout Terms of Responsible Use\n\n- TriScout is provided strictly for legitimate defensive security research, auditing, and educational purposes.\n- You may only scan domains and systems that you own or have explicit written authorization to assess.\n- Scanning private, internal, or loopback infrastructure is prohibited.\n`
};

function wantsMarkdown(req) {
    const accept = String(req.headers['accept'] || '').toLowerCase();
    if (!accept.includes('text/markdown')) return false;
    const mdIdx = accept.indexOf('text/markdown');
    const htmlIdx = accept.indexOf('text/html');
    return htmlIdx === -1 || mdIdx < htmlIdx;
}

function jsonLdBlock(...blocks) {
    return blocks
        .filter(Boolean)
        .map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`)
        .join('\n    ');
}

// Fills the __SEO_*__ tokens in a page template for one route.
function fillSeoTokens(template, routePath, extraJsonLd) {
    const meta = SEO.PAGES[routePath] || SEO.PAGES['/'];
    const canonical = SEO.SITE.origin + (routePath === '/' ? '/' : routePath);
    const crumbs = meta.breadcrumb
        ? SEO.breadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: meta.breadcrumb, path: routePath }
        ])
        : null;

    return template
        .replaceAll('__SEO_TITLE__', escapeHtml(meta.title))
        .replaceAll('__SEO_DESCRIPTION__', escapeHtml(meta.description))
        .replaceAll('__SEO_ROBOTS__', meta.robots || 'index,follow')
        .replaceAll('__SEO_CANONICAL__', canonical)
        .replaceAll('__SEO_H1__', escapeHtml(meta.h1))
        .replaceAll('__SEO_JSONLD__', jsonLdBlock(crumbs, extraJsonLd));
}

function renderLegalHtml(title, heading, items, routePath) {
    const listHtml = items
        .map((i) => `<li><strong>${escapeHtml(i.label)}:</strong> ${escapeHtml(i.text)}</li>`)
        .join('');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml((SEO.PAGES[routePath] || {}).title || title + ' — TriScout')}</title>
  <meta name="description" content="${escapeHtml((SEO.PAGES[routePath] || {}).description || '')}" />
  <meta name="robots" content="${escapeHtml((SEO.PAGES[routePath] || {}).robots || 'index,follow')}" />
  <link rel="canonical" href="${SEO.SITE.origin}${routePath === '/' ? '/' : routePath}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  ${jsonLdBlock(SEO.PAGES[routePath] && SEO.PAGES[routePath].breadcrumb
        ? SEO.breadcrumbSchema([{ name: 'Home', path: '/' }, { name: SEO.PAGES[routePath].breadcrumb, path: routePath }])
        : null)}
  <link rel="stylesheet" href="/css/site-kinetic.css?v=1" />
  <script src="/js/kinetic.js?v=1" defer></script>
</head>
<body class="k-doc">
  <main>
    <div class="k-bar">
      <a class="k-mark" href="/">TriScout</a>
      <a href="/">Back</a>
    </div>
    <h1><span class="k-mask"><span>${escapeHtml(heading)}</span></span></h1>
    <ul>${listHtml}</ul>
    <div class="k-foot">
      <span>TriScout v2.4</span>
      <span><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span>
    </div>
  </main>
</body>
</html>`;
}

app.get('/llms.txt', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Vary', 'Accept');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.status(200).send(LLMS_TXT_CONTENT);
});

// One page: the animated sign-in. The landing page is not served - it was not
// what was asked for, and two pages was the problem to begin with.
app.get(['/', '/login', '/index.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Accept');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(fillSeoTokens(AUTH_HTML_CONTENT, '/'));
});

app.get('/privacy', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Vary', 'Accept');
    if (wantsMarkdown(req)) {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        return res.status(200).send(ROUTE_MARKDOWN_MAP['/privacy']);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(renderLegalHtml('Privacy Policy', 'TriScout Privacy Policy', [
        { label: 'Data Collected', text: 'Operator username, email address, salted scrypt password hash, and authorized scan logs.' },
        { label: 'Database Isolation', text: 'Multi-tenant Neon PostgreSQL Row-Level Security (RLS) isolates every user account.' },
        { label: 'Email & OAuth', text: 'Transactional SMTP delivers 2FA OTPs and requested scan reports; GitHub OAuth is optional.' },
        { label: 'Session Analytics', text: 'Microsoft Clarity records anonymised session behaviour (clicks, scrolling, heatmaps) to help improve the interface. It is not used to identify you and never touches scan results.' },
        { label: 'Account Deletion', text: 'Permanently delete your account and scan logs anytime from Account & System -> Delete Account Data.' }
    ], '/privacy'));
});

app.get('/terms', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Vary', 'Accept');
    if (wantsMarkdown(req)) {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        return res.status(200).send(ROUTE_MARKDOWN_MAP['/terms']);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(renderLegalHtml('Terms of Use', 'Terms of Responsible Use', [
        { label: 'Authorized Scope Only', text: 'Only assess domains and systems that you own or have explicit permission to test.' },
        { label: 'No Internal Scanning', text: 'Probing private, loopback, or internal network ranges is strictly prohibited.' },
        { label: 'Passive Assessment', text: 'TriScout performs non-intrusive HTTP header, DNS, and public source posture audits.' }
    ], '/terms'));
});

app.use(express.static(path.join(__dirname, '../public'), {
    index: false,
    // Every asset URL carries ?v=, so a long max-age is safe: a changed file
    // gets a new query string. Without this express sends max-age=0 and the
    // browser revalidates every stylesheet and script on every page load.
    setHeaders(res, filePath) {
        if (/\.(css|js|svg|png|ico|ttf|woff2?)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }
}));

app.get('/favicon.ico', (req, res) => {
    // Browsers that still ask for .ico get the adaptive icon, not the in-page
    // mark: the tab bar is light or dark depending on the user, and the page is
    // always black.
    res.type('image/svg+xml');
    res.sendFile(path.join(__dirname, '../public/favicon.svg'));
});

// ============================================================================
// Health Check Endpoint (DB + SMTP Readiness)
// ============================================================================
// Public health check: reachable, and whether the database answers. Deliberately
// says nothing about versions or which integrations are wired up — that was useful
// reconnaissance for anyone timing an attack.
app.get(['/health', '/api/health'], async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    // Report what is actually configured, not just that the process is up. The
    // sign-in outage ran for hours because nothing said the mailer was broken.
    const mailCfg = normalizeSmtpConfig(getEnv);
    const mailer = mailCfg.apiConfigured ? 'brevo-api' : (mailCfg.smtpConfigured ? 'smtp' : 'unconfigured');

    if (!DATABASE_URL) {
        return res.status(503).json({ status: 'degraded', database: 'unconfigured', mailer });
    }
    try {
        await Promise.race([
            sql`SELECT 1 AS ok`,
            new Promise((_, reject) => setTimeout(() => reject(new Error('DB health timeout')), 3000))
        ]);
        return res.status(200).json({ status: 'ok', database: 'ok', mailer });
    } catch (err) {
        logFlow('ERROR', 'HEALTH_CHECK_FAILED', { message: err.message });
        return res.status(503).json({ status: 'degraded', database: 'error', mailer });
    }
});

// ============================================================================
// 2. Bounded Token Bucket Rate Limiters (OTP, Auth, Scan, Email Report)
// ============================================================================
const MAX_BUCKET_KEYS = 5000;
const tokenBuckets = new Map();
const authVerifyBuckets = new Map();
const reportBuckets = new Map();
const scanBuckets = new Map();
const deepScanBuckets = new Map();

function checkRateLimit(store, key, capacity, windowMs) {
    const now = Date.now();
    const cleanKey = String(key || 'anon').toLowerCase().slice(0, 128);

    if (store.size >= MAX_BUCKET_KEYS && !store.has(cleanKey)) {
        // Evict the oldest quarter rather than wiping every bucket: a clear()
        // let an attacker reset the limits protecting their own brute force.
        const evictCount = Math.ceil(store.size / 4);
        const it = store.keys();
        for (let i = 0; i < evictCount; i++) {
            const next = it.next();
            if (next.done) break;
            store.delete(next.value);
        }
    }

    let bucket = store.get(cleanKey);
    if (!bucket || (now - bucket.lastRefill) > windowMs) {
        bucket = { tokens: capacity, lastRefill: now };
    }

    if (bucket.tokens <= 0) {
        store.set(cleanKey, bucket);
        return {
            allowed: false,
            waitSec: Math.max(1, Math.ceil((windowMs - (now - bucket.lastRefill)) / 1000))
        };
    }

    bucket.tokens -= 1;
    store.set(cleanKey, bucket);
    return { allowed: true, remaining: bucket.tokens };
}

// ============================================================================
// Shared token bucket
// The in-memory Map above is only a per-instance fallback: on serverless each
// lambda has its own memory, so limits multiplied with concurrency and could be
// flushed by spraying unique keys. When a database is configured the bucket is
// consumed atomically in one upsert, so the ceiling holds across every instance.
// ============================================================================
let rateLimitTableReady = false;

async function ensureRateLimitTable() {
    if (rateLimitTableReady) return;
    await sql`
        CREATE TABLE IF NOT EXISTS rate_limits (
            bucket_key VARCHAR(220) PRIMARY KEY,
            tokens INTEGER NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `;
    rateLimitTableReady = true;
}

async function consumeRateLimit(store, key, capacity, windowMs) {
    if (!DATABASE_URL) return checkRateLimit(store, key, capacity, windowMs);

    const cleanKey = String(key || 'anon').toLowerCase().slice(0, 200);
    try {
        await ensureRateLimitTable();
        const rows = await sql`
            INSERT INTO rate_limits AS rl (bucket_key, tokens, updated_at)
            VALUES (${cleanKey}, ${capacity - 1}, NOW())
            ON CONFLICT (bucket_key) DO UPDATE
            SET tokens = CASE
                    WHEN rl.updated_at <= NOW() - make_interval(secs => ${windowMs / 1000})
                    THEN ${capacity - 1}
                    ELSE rl.tokens - 1
                END,
                updated_at = CASE
                    WHEN rl.updated_at <= NOW() - make_interval(secs => ${windowMs / 1000})
                    THEN NOW()
                    ELSE rl.updated_at
                END
            RETURNING tokens, updated_at
        `;
        const row = rows && rows[0];
        if (!row) return checkRateLimit(store, key, capacity, windowMs);

        const tokens = Number(row.tokens);
        if (tokens < 0) {
            const updatedAt = new Date(row.updated_at).getTime();
            const waitSec = Math.max(1, Math.ceil((windowMs - (Date.now() - updatedAt)) / 1000));
            return { allowed: false, waitSec };
        }
        return { allowed: true, remaining: tokens };
    } catch (err) {
        logFlow('WARN', 'RATE_LIMIT_SHARED_UNAVAILABLE', { message: err.message });
        return checkRateLimit(store, key, capacity, windowMs);
    }
}

async function checkTokenBucket(key) {
    return consumeRateLimit(tokenBuckets, key, 5, 60000);
}

// ============================================================================
// 3. Database Tables, Atomic RLS & Cryptographic OTP Helpers
// ============================================================================
// Login lookup. Kept as a constant so it can never be assembled from input.
const LOGIN_LOOKUP_SQL = `SELECT username, display_name, email, password_hash, avatar_url, provider
    FROM users
    WHERE username_lookup = $1 OR LOWER(email) = LOWER($2)
    LIMIT 1`;

const MAX_OTP_ATTEMPTS = 5;
let isDbInitialized = false;

function clientIp(req) {
    const fwd = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
    return cleanInput(fwd || (req.ip || ''), 64) || null;
}

async function ensureUsersTable() {
    if (isDbInitialized) return;

    await sql`
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username VARCHAR(255) UNIQUE NOT NULL,
            email VARCHAR(255) UNIQUE,
            password_hash TEXT,
            avatar_url TEXT,
            provider VARCHAR(50) DEFAULT 'local',
            is_verified BOOLEAN DEFAULT TRUE,
            last_login TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255)`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT TRUE`;

    // Usernames are stored as a salted scrypt hash; the readable name lives in
    // display_name, and lookups match username_lookup (a peppered HMAC), because
    // a salted hash is non-deterministic and cannot be queried.
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS username_hash TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS username_lookup VARCHAR(64)`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(255)`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lookup ON users (username_lookup)`;

    // Backfill existing rows once, from the plaintext column.
    const pending = await sql`SELECT id, username FROM users WHERE username_lookup IS NULL LIMIT 500`;
    const rows = pending.filter((row) => row && row.username);
    if (rows.length) {
        // One statement for the whole batch. The loop this replaces was a query
        // per row - 500 round trips to Neon on the cold start that hit it.
        await sql.query(
            `UPDATE users AS u
                SET username_hash = v.h,
                    username_lookup = v.l,
                    display_name = COALESCE(u.display_name, v.n)
               FROM unnest($1::text[], $2::text[], $3::text[], $4::int[]) AS v(h, l, n, id)
              WHERE u.id = v.id`,
            [
                rows.map((r) => hashSecret(r.username)),
                rows.map((r) => blindIndex(r.username, USERNAME_PEPPER)),
                rows.map((r) => r.username),
                rows.map((r) => r.id)
            ]
        );
    }

    await sql`
        CREATE TABLE IF NOT EXISTS auth_otps (
            email VARCHAR(255) PRIMARY KEY,
            username VARCHAR(255),
            password_hash TEXT,
            otp_code VARCHAR(64) NOT NULL,
            purpose VARCHAR(30) NOT NULL,
            attempts INTEGER DEFAULT 0,
            expires_at TIMESTAMP NOT NULL
        )
    `;
    await sql`ALTER TABLE auth_otps ALTER COLUMN otp_code TYPE VARCHAR(64)`;
    await sql`ALTER TABLE auth_otps ADD COLUMN IF NOT EXISTS attempts INTEGER DEFAULT 0`;

    await sql`
        CREATE TABLE IF NOT EXISTS scan_logs (
            id SERIAL PRIMARY KEY,
            owner_username VARCHAR(255) NOT NULL,
            target_url TEXT NOT NULL,
            score INTEGER NOT NULL,
            report TEXT,
            scanned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `;

    await sql`ALTER TABLE users ENABLE ROW LEVEL SECURITY`;
    await sql`ALTER TABLE auth_otps ENABLE ROW LEVEL SECURITY`;
    // scan_logs started as (target, score, report, scanned_at). That shape cannot
    // answer "who authorised this scan" or "what changed since last time", and a
    // TIMESTAMP without a zone drifts across deploys.
    await sql`ALTER TABLE scan_logs ALTER COLUMN scanned_at TYPE TIMESTAMPTZ USING scanned_at AT TIME ZONE 'UTC'`;
    await sql`ALTER TABLE scan_logs ADD COLUMN IF NOT EXISTS findings JSONB`;
    await sql`ALTER TABLE scan_logs ADD COLUMN IF NOT EXISTS duration_ms INTEGER`;
    await sql`ALTER TABLE scan_logs ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`;
    await sql`ALTER TABLE scan_logs ADD COLUMN IF NOT EXISTS requester_ip TEXT`;
    await sql`ALTER TABLE scan_logs ADD COLUMN IF NOT EXISTS user_agent TEXT`;

    await sql`ALTER TABLE scan_logs ENABLE ROW LEVEL SECURITY`;

    await sql`DROP POLICY IF EXISTS users_rls_policy ON users`;
    await sql`
        CREATE POLICY users_rls_policy ON users
        USING (
            current_setting('app.current_user', true) = '__SYSTEM_AUTH__'
            OR LOWER(username) = LOWER(current_setting('app.current_user', true))
        )
        WITH CHECK (
            current_setting('app.current_user', true) = '__SYSTEM_AUTH__'
            OR LOWER(username) = LOWER(current_setting('app.current_user', true))
        )
    `;

    await sql`DROP POLICY IF EXISTS otps_rls_policy ON auth_otps`;
    await sql`
        CREATE POLICY otps_rls_policy ON auth_otps
        USING (current_setting('app.current_user', true) = '__SYSTEM_AUTH__')
        WITH CHECK (current_setting('app.current_user', true) = '__SYSTEM_AUTH__')
    `;

    await sql`DROP POLICY IF EXISTS scan_logs_rls_policy ON scan_logs`;
    await sql`
        CREATE POLICY scan_logs_rls_policy ON scan_logs
        USING (LOWER(owner_username) = LOWER(current_setting('app.current_user', true)))
        WITH CHECK (LOWER(owner_username) = LOWER(current_setting('app.current_user', true)))
    `;

    isDbInitialized = true;
}

async function runRlsBatch(username, buildQueries) {
    const safeUser = String(username || '').replace(/[^a-zA-Z0-9_@.-]/g, '');
    const results = await sql.transaction([
        sql`SELECT set_config('app.current_user', ${safeUser}, true)`,
        ...buildQueries()
    ]);
    return results.slice(1);
}

const MIN_PASSWORD_LENGTH = 12;

// Small blocklist of the passwords that show up first in every credential dump.
// Not a substitute for a breach-corpus check, but it removes the worst choices.
const COMMON_PASSWORDS = new Set([
    'password', 'password1', 'password123', 'passw0rd', '123456', '12345678',
    '123456789', '1234567890', 'qwerty', 'qwerty123', 'abc123', 'iloveyou',
    'admin', 'admin123', 'administrator', 'letmein', 'welcome', 'welcome1',
    'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess',
    'trustno1', 'changeme', 'secret', 'master', 'login', 'triscout'
]);

function validatePasswordPolicy(password, username, email) {
    if (typeof password !== 'string') return 'Passkey is required.';
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `Passkey must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    }
    if (password.length > 128) return 'Passkey must be 128 characters or fewer.';
    const lower = password.toLowerCase();
    // Also catch the padded variants (password1234, qwerty2024) that top the dumps.
    const stripped = lower.replace(/[0-9!@#$%^&*._-]+$/, '');
    if (COMMON_PASSWORDS.has(lower) || (stripped.length >= 4 && COMMON_PASSWORDS.has(stripped))) {
        return 'That passkey is too common. Choose another.';
    }
    if (username && lower.includes(String(username).toLowerCase()) && String(username).length >= 3) {
        return 'Passkey must not contain your username.';
    }
    const local = email ? String(email).split('@')[0].toLowerCase() : '';
    if (local && local.length >= 3 && lower.includes(local)) {
        return 'Passkey must not contain your email address.';
    }
    if (/^(.)\1+$/.test(password)) return 'Passkey must not be a single repeated character.';
    return null;
}

// Salted scrypt hash, format "<salt hex>:<derived hex>". Shared with the
// username hash so both secrets are stored the same way.
function hashPassword(password) {
    return hashSecret(password);
}

async function verifyPassword(password, storedHash) {
    return verifySecret(password, storedHash);
}


function generateOTP() {
    // Upper bound is exclusive in crypto.randomInt, so 1000000 covers 100000..999999
    return String(crypto.randomInt(100000, 1000000));
}

function hashOtp(email, purpose, otp) {
    return crypto
        .createHmac('sha256', JWT_SECRET)
        .update(`${String(email).toLowerCase()}:${purpose}:${otp}`)
        .digest('hex');
}

function verifyOtpHash(email, purpose, inputOtp, storedHash) {
    if (typeof storedHash !== 'string' || !otpRegex.test(inputOtp)) return false;
    if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false;
    const expected = Buffer.from(hashOtp(email, purpose, inputOtp), 'hex');
    const actual = Buffer.from(storedHash, 'hex');
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
}

// Verifies hashed OTP with attempt cap + atomic single-use claim (prevents replay race conditions)
async function verifyAndClaimOtp(email, purpose, inputOtp) {
    if (!otpRegex.test(inputOtp)) {
        return { ok: false, error: 'Please enter a valid 6-digit verification code.' };
    }

    const [records] = await runRlsBatch('__SYSTEM_AUTH__', () => [
        sql`
            SELECT email, username, password_hash, otp_code, purpose, attempts
            FROM auth_otps
            WHERE LOWER(email) = LOWER(${email}) AND purpose = ${purpose} AND expires_at > NOW()
            LIMIT 1
        `
    ]);

    if (records.length === 0) {
        return { ok: false, error: 'Invalid or expired verification code.' };
    }

    const rec = records[0];
    if (!verifyOtpHash(email, purpose, inputOtp, rec.otp_code)) {
        const nextAttempts = Number(rec.attempts || 0) + 1;
        await runRlsBatch('__SYSTEM_AUTH__', () => [
            nextAttempts >= MAX_OTP_ATTEMPTS
                ? sql`DELETE FROM auth_otps WHERE LOWER(email) = LOWER(${email})`
                : sql`UPDATE auth_otps SET attempts = ${nextAttempts} WHERE LOWER(email) = LOWER(${email})`
        ]);
        return {
            ok: false,
            error: nextAttempts >= MAX_OTP_ATTEMPTS
                ? 'Too many failed attempts. Please request a new verification code.'
                : 'Invalid or expired verification code.'
        };
    }

    // Atomic single-use claim: only one concurrent request can claim the matched OTP row
    const [claimed] = await runRlsBatch('__SYSTEM_AUTH__', () => [
        sql`
            DELETE FROM auth_otps
            WHERE LOWER(email) = LOWER(${email})
              AND purpose = ${purpose}
              AND otp_code = ${rec.otp_code}
              AND expires_at > NOW()
            RETURNING email, username, password_hash
        `
    ]);

    if (!claimed || claimed.length === 0) {
        return { ok: false, error: 'Invalid or expired verification code.' };
    }

    return { ok: true, record: claimed[0] };
}

function createResetContextToken(emailOrNull) {
    const signed = jwt.sign(
        { purpose: 'reset_ctx', sub: emailOrNull || null },
        JWT_SECRET,
        { algorithm: 'HS256', expiresIn: '15m', jwtid: crypto.randomUUID() }
    );
    return `rctx:${signed}`;
}

function resolveResetEmail(rawInput) {
    if (typeof rawInput !== 'string') return null;
    const trimmed = rawInput.trim();
    if (trimmed.startsWith('rctx:')) {
        try {
            const decoded = jwt.verify(trimmed.slice(5), JWT_SECRET, {
                algorithms: ['HS256'],
                maxAge: '15m'
            });
            if (decoded && decoded.purpose === 'reset_ctx' && typeof decoded.sub === 'string' && emailRegex.test(decoded.sub)) {
                return decoded.sub.toLowerCase();
            }
            return null;
        } catch (err) {
            return null;
        }
    }
    return emailRegex.test(trimmed) ? trimmed.toLowerCase() : null;
}

// ============================================================================
// 4. Registration & OTP Verification
// ============================================================================
app.post('/api/auth/register-request', async (req, res) => {
    const username = cleanInput(req.body.username, 30);
    const email = cleanInput(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!username || !email || !password) {
        return res.status(400).json({ success: false, error: 'Username, Email, and Passkey are required.' });
    }
    if (!usernameRegex.test(username)) {
        return res.status(400).json({ success: false, error: 'Username must be 3-30 characters (letters, numbers, _ or -).' });
    }
    if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }
    const policyError = validatePasswordPolicy(password, username, email);
    if (policyError) {
        return res.status(400).json({ success: false, error: policyError });
    }
    if (ADMIN_USER && username.toLowerCase() === ADMIN_USER.toLowerCase()) {
        return res.status(409).json({ success: false, error: 'This username is reserved. Please choose a different name.' });
    }

    if (!isMailerConfigured()) {
        logFlow('ERROR', 'REGISTER_OTP_SMTP_UNCONFIGURED', {});
        return res.status(503).json({
            success: false,
            error: 'Email delivery service is temporarily unavailable. Please try again later.'
        });
    }

    const ipCheck = await consumeRateLimit(authVerifyBuckets, `reg_ip:${getClientIp(req)}`, 10, 60000);
    if (!ipCheck.allowed) {
        return res.status(429).json({
            success: false,
            error: `Too many requests. Please wait ${ipCheck.waitSec}s before trying again.`
        });
                      }

         const bucketCheck = await checkTokenBucket(email);
    if (!bucketCheck.allowed) {
        return res.status(429).json({
            success: false,
            error: `Rate limit exceeded. Please wait ${bucketCheck.waitSec}s before requesting another OTP.`
        });
    }

    const otp = generateOTP();
    const otpHash = hashOtp(email, 'register', otp);
    const passHash = hashPassword(password);

    try {
        await ensureUsersTable();
        const [existingUser] = await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                SELECT username, email FROM users
                WHERE username_lookup = ${blindIndex(username, USERNAME_PEPPER)} OR LOWER(email) = LOWER(${email})
                LIMIT 1
            `
        ]);

        if (existingUser.length > 0) {
            const msg = existingUser[0].username && existingUser[0].username.toLowerCase() === username.toLowerCase()
                ? `Username "${username}" is already taken! Please choose another name.`
                : 'This email address is already registered.';
            return res.status(409).json({ success: false, error: msg });
        }

        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                INSERT INTO auth_otps (email, username, password_hash, otp_code, purpose, attempts, expires_at)
                VALUES (${email}, ${username}, ${passHash}, ${otpHash}, 'register', 0, NOW() + INTERVAL '10 minutes')
                ON CONFLICT (email) DO UPDATE
                SET username = EXCLUDED.username,
                    password_hash = EXCLUDED.password_hash,
                    otp_code = EXCLUDED.otp_code,
                    purpose = 'register',
                    attempts = 0,
                    expires_at = NOW() + INTERVAL '10 minutes'
            `
        ]);
    } catch (dbErr) {
        logFlow('ERROR', 'REGISTER_OTP_DB_FAILED', { code: dbErr.code || null, message: dbErr.message });
        return res.status(500).json({ success: false, error: 'Database error while preparing verification code.' });
    }

    try {
        await sendTriScoutEmail({
            to: email,
            subject: 'Your TriScout sign-up code',
            text: `Hello Operator ${username},\n\nYour TriScout v2.4 TAC-OPS registration verification code is: ${otp}\n\nThis code expires in 10 minutes and can be used once.

You are receiving this because someone entered this address while creating a TriScout account. If that was not you, no action is needed - the account cannot be created without this code.`,
            html: buildOtpEmailHtml(username, 'Registration Verification', otp)
        }, { logger: logFlow });

        return res.json({
            success: true,
            status: 'sent',
            message: `Verification code sent to ${email} (Tokens remaining: ${bucketCheck.remaining}/5)`
        });
    } catch (mailErr) {
        try {
            await runRlsBatch('__SYSTEM_AUTH__', () => [
                sql`DELETE FROM auth_otps WHERE LOWER(email) = LOWER(${email}) AND purpose = 'register'`
            ]);
        } catch (cleanupErr) {
            logFlow('WARN', 'OTP_CLEANUP_FAILED', { message: cleanupErr.message });
        }

        return res.status(502).json({
            success: false,
            error: mailErr.userMessage || 'Failed to send verification email.'
        });
    }
});

app.post('/api/auth/register-verify', async (req, res) => {
    const email = cleanInput(req.body.email, 254).toLowerCase();
    const otp = cleanInput(req.body.otp, 10);

    if (!emailRegex.test(email) || !otp) {
        return res.status(400).json({ success: false, error: 'Email and 6-digit verification code are required.' });
    }

    const rate = await consumeRateLimit(authVerifyBuckets, `regv:${getClientIp(req)}:${email}`, 8, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Too many verification attempts. Wait ${rate.waitSec}s.`
        });
    }

    try {
        await ensureUsersTable();
        const check = await verifyAndClaimOtp(email, 'register', otp);
        if (!check.ok) {
            return res.status(400).json({ success: false, error: check.error });
        }

        const pending = check.record;
        const [nameTaken] = await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`SELECT id FROM users WHERE username_lookup = ${blindIndex(pending.username, USERNAME_PEPPER)} OR LOWER(email) = LOWER(${pending.email}) LIMIT 1`
        ]);
        if (nameTaken.length > 0) {
            return res.status(409).json({ success: false, error: 'Username or email was just taken. Please register again.' });
        }

        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                INSERT INTO users (username, username_hash, username_lookup, display_name, email, password_hash, provider, is_verified, last_login)
                VALUES (${pending.username}, ${hashSecret(pending.username)}, ${blindIndex(pending.username, USERNAME_PEPPER)}, ${pending.username}, ${pending.email}, ${pending.password_hash}, 'registered', TRUE, NOW())
            `
        ]);

        const token = signAuthToken({
            user: pending.username,
            email: pending.email,
            provider: 'registered'
        });
        return res.json({ success: true, token });
    } catch (err) {
        logFlow('ERROR', 'REGISTER_VERIFY_FAILED', { code: err.code || null, message: err.message });
        return res.status(500).json({ success: false, error: 'Could not complete registration.' });
    }
});

// ============================================================================
// 5. Sign-In & 2FA OTP (Hardened against OAuth Account Takeover)
// ============================================================================
app.post('/api/auth/login', async (req, res) => {
    const username = cleanInput(req.body.username, 254);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const providedEmail = cleanInput(req.body.email, 254).toLowerCase();

    if (!username || !password) {
        return res.status(400).json({ success: false, error: 'Username and passkey are required.' });
    }

    const loginRate = await consumeRateLimit(authVerifyBuckets, `login:${getClientIp(req)}:${username.toLowerCase()}`, 10, 60000);
    if (!loginRate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Too many login attempts. Please wait ${loginRate.waitSec}s.`
        });
    }

    // Environment-credential shortcut: only when no mail relay is configured, i.e.
    // a local install that cannot send an OTP anyway. As soon as SMTP is set up,
    // every sign-in goes through the emailed code like any other operator.
    if (!isMailerConfigured() && ADMIN_USER && ADMIN_PASS &&
        safeEqualStrings(username, ADMIN_USER) && safeEqualStrings(password, ADMIN_PASS)) {
        logFlow('WARN', 'ENV_ADMIN_LOGIN_NO_2FA', { user: ADMIN_USER });
        const token = signAuthToken({ user: ADMIN_USER, provider: 'local' });
        return res.json({ success: true, token });
    }

    let userRecord;
    let targetEmail;
    let otp;
    let bucketCheck;

    try {
        await ensureUsersTable();
        // Prepared statement: constant text, the operator's input bound as $1/$2.
        // Quotes, comment markers and UNION payloads are matched as literal text.
        // See test/sql-injection.test.js.
        const [rows] = await runRlsBatch('__SYSTEM_AUTH__', () => [
            bindStatement(sql, LOGIN_LOOKUP_SQL, [blindIndex(username, USERNAME_PEPPER), username])
        ]);

        if (rows.length === 0) {
            return res.status(401).json({ success: false, error: 'ACCESS DENIED: Invalid credentials.' });
        }

        userRecord = rows[0];

        // Prevent hijacking GitHub OAuth or passwordless accounts via password login
        if (userRecord.provider === 'github' || !userRecord.password_hash) {
            return res.status(403).json({
                success: false,
                error: 'This account uses GitHub OAuth. Please sign in with "Continue with GitHub".'
            });
        }

        const isValid = await verifyPassword(password, userRecord.password_hash);
        if (!isValid) {
            return res.status(401).json({ success: false, error: 'ACCESS DENIED: Invalid credentials.' });
        }

        targetEmail = userRecord.email || providedEmail;
        if (!targetEmail) {
            return res.json({
                success: false,
                needsEmail: true,
                error: 'Your existing account has no email linked. Please enter your email below to receive a sign-in OTP.'
            });
        }

        if (!userRecord.email) {
            if (!emailRegex.test(providedEmail)) {
                return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
            }
            const [emailUsed] = await runRlsBatch('__SYSTEM_AUTH__', () => [
                sql`SELECT id FROM users WHERE LOWER(email) = LOWER(${providedEmail}) LIMIT 1`
            ]);
            if (emailUsed.length > 0) {
                return res.status(409).json({ success: false, error: 'This email address is already linked to another account.' });
            }
        }

        if (!isMailerConfigured()) {
            logFlow('ERROR', 'LOGIN_OTP_SMTP_UNCONFIGURED', {});
            return res.status(503).json({
                success: false,
                error: 'Email delivery service is temporarily unavailable. Please try again later.'
            });
        }

        bucketCheck = await checkTokenBucket(targetEmail);
        if (!bucketCheck.allowed) {
            return res.status(429).json({
                success: false,
                error: `Rate limit exceeded. Please wait ${bucketCheck.waitSec}s.`
            });
        }

        otp = generateOTP();
        const otpHash = hashOtp(targetEmail, 'login', otp);

        await runRlsBatch('__SYSTEM_AUTH__', () => [
            ...(!userRecord.email && providedEmail
                ? [sql`UPDATE users SET email = ${providedEmail} WHERE username = ${userRecord.username}`]
                : []),
            sql`
                INSERT INTO auth_otps (email, username, otp_code, purpose, attempts, expires_at)
                VALUES (${targetEmail}, ${userRecord.username}, ${otpHash}, 'login', 0, NOW() + INTERVAL '10 minutes')
                ON CONFLICT (email) DO UPDATE
                SET username = EXCLUDED.username,
                    otp_code = EXCLUDED.otp_code,
                    purpose = 'login',
                    attempts = 0,
                    expires_at = NOW() + INTERVAL '10 minutes'
            `
        ]);
    } catch (dbErr) {
        logFlow('ERROR', 'LOGIN_AUTH_DB_FAILED', { code: dbErr.code || null, message: dbErr.message });
        return res.status(500).json({ success: false, error: 'Authentication service unavailable.' });
    }

    try {
        await sendTriScoutEmail({
            to: targetEmail,
            subject: 'Your TriScout sign-in code',
            text: `Hello Operator ${userRecord.username},\n\nYour TriScout 2FA Sign-In OTP code is: ${otp}\n\nThis code expires in 10 minutes and can be used once.

You are receiving this because someone entered this address while signing in to TriScout. If that was not you, someone may have your password - change it.`,
            html: buildOtpEmailHtml(userRecord.username, '2FA Sign-In Verification', otp)
        }, { logger: logFlow });

        return res.json({
            success: true,
            status: 'sent',
            requireOtp: true,
            email: targetEmail,
            message: `Sign-In OTP sent to ${targetEmail} (Tokens remaining: ${bucketCheck.remaining}/5)`
        });
    } catch (mailErr) {
        try {
            await runRlsBatch('__SYSTEM_AUTH__', () => [
                sql`DELETE FROM auth_otps WHERE LOWER(email) = LOWER(${targetEmail}) AND purpose = 'login'`
            ]);
        } catch (cleanupErr) {
            logFlow('WARN', 'LOGIN_OTP_CLEANUP_FAILED', { message: cleanupErr.message });
        }

        return res.status(502).json({
            success: false,
            error: mailErr.userMessage || 'Failed to send sign-in OTP email.'
        });
    }
});

app.post('/api/auth/login-verify', async (req, res) => {
    const email = cleanInput(req.body.email, 254).toLowerCase();
    const otp = cleanInput(req.body.otp, 10);

    if (!emailRegex.test(email) || !otp) {
        return res.status(400).json({ success: false, error: 'Email and 6-digit OTP code are required.' });
    }

    const rate = await consumeRateLimit(authVerifyBuckets, `loginv:${getClientIp(req)}:${email}`, 8, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Too many verification attempts. Wait ${rate.waitSec}s.`
        });
    }

    try {
        await ensureUsersTable();
        const check = await verifyAndClaimOtp(email, 'login', otp);
        if (!check.ok) {
            return res.status(400).json({ success: false, error: check.error });
        }

        const [userRows] = await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                SELECT username, email, avatar_url, provider FROM users
                WHERE username_lookup = ${blindIndex(check.record.username, USERNAME_PEPPER)} OR LOWER(email) = LOWER(${email})
                LIMIT 1
            `
        ]);

        if (userRows.length === 0) {
            return res.status(404).json({ success: false, error: 'User record not found.' });
        }

        const u = userRows[0];
        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`UPDATE users SET last_login = NOW(), is_verified = TRUE WHERE username = ${u.username}`
        ]);

        const token = signAuthToken({
            user: u.username,
            email: u.email || email,
            avatar: u.avatar_url,
            provider: u.provider || 'registered'
        });
        return res.json({ success: true, token });
    } catch (err) {
        logFlow('ERROR', 'LOGIN_VERIFY_FAILED', { code: err.code || null, message: err.message });
        return res.status(500).json({ success: false, error: 'Failed to verify sign-in OTP.' });
    }
});

// ============================================================================
// 6. Forgot & Reset Passkey (Zero Email Leakage + Anti-Enumeration)
// ============================================================================
app.post('/api/auth/forgot-password', async (req, res) => {
    const identifier = cleanInput(req.body.identifier, 254);
    if (!identifier) {
        return res.status(400).json({ success: false, error: 'Please enter your registered Email or Username.' });
    }

    if (!isMailerConfigured()) {
        logFlow('ERROR', 'RESET_OTP_SMTP_UNCONFIGURED', {});
        return res.status(503).json({
            success: false,
            error: 'Email delivery service is temporarily unavailable. Please try again later.'
        });
    }

    const ipRate = await consumeRateLimit(authVerifyBuckets, `forgot_ip:${getClientIp(req)}`, 8, 60000);
    if (!ipRate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Rate limit exceeded. Please wait ${ipRate.waitSec}s.`
        });
    }

    let user;
    let otp;
    let bucketCheck;

    try {
        await ensureUsersTable();
        const [rows] = await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                SELECT username, email, provider FROM users
                WHERE LOWER(email) = LOWER(${identifier}) OR username_lookup = ${blindIndex(identifier, USERNAME_PEPPER)}
                LIMIT 1
            `
        ]);

        // Prevent account enumeration and private email leakage
        if (rows.length === 0 || !rows[0].email || rows[0].provider === 'github') {
            return res.json({
                success: true,
                status: 'sent',
                email: createResetContextToken(null),
                message: 'If a matching password account exists, a 6-digit reset code has been sent.'
            });
        }

        user = rows[0];
        bucketCheck = await checkTokenBucket(user.email);
        if (!bucketCheck.allowed) {
            return res.status(429).json({
                success: false,
                error: `Rate limit exceeded. Please wait ${bucketCheck.waitSec}s.`
            });
        }

        otp = generateOTP();
        const otpHash = hashOtp(user.email, 'reset', otp);

        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                INSERT INTO auth_otps (email, username, otp_code, purpose, attempts, expires_at)
                VALUES (${user.email}, ${user.username}, ${otpHash}, 'reset', 0, NOW() + INTERVAL '10 minutes')
                ON CONFLICT (email) DO UPDATE
                SET username = EXCLUDED.username,
                    otp_code = EXCLUDED.otp_code,
                    purpose = 'reset',
                    attempts = 0,
                    expires_at = NOW() + INTERVAL '10 minutes'
            `
        ]);
    } catch (dbErr) {
        logFlow('ERROR', 'FORGOT_PASSWORD_DB_FAILED', { code: dbErr.code || null, message: dbErr.message });
        return res.status(500).json({ success: false, error: 'Database error while preparing reset code.' });
    }

    try {
        await sendTriScoutEmail({
            to: user.email,
            subject: 'Your TriScout password reset code',
            text: `Hello Operator ${user.username},\n\nYour TriScout password reset code is: ${otp}\n\nThis code expires in 10 minutes and can be used once.

You are receiving this because someone asked to reset the passkey for this TriScout account. If that was not you, ignore this email - your passkey stays as it is.`,
            html: buildOtpEmailHtml(user.username, 'Passkey Reset Verification', otp)
        }, { logger: logFlow });

        return res.json({
            success: true,
            status: 'sent',
            email: createResetContextToken(user.email),
            message: 'If a matching password account exists, a 6-digit reset code has been sent.'
        });
    } catch (mailErr) {
        try {
            await runRlsBatch('__SYSTEM_AUTH__', () => [
                sql`DELETE FROM auth_otps WHERE LOWER(email) = LOWER(${user.email}) AND purpose = 'reset'`
            ]);
        } catch (cleanupErr) {
            logFlow('WARN', 'RESET_OTP_CLEANUP_FAILED', { message: cleanupErr.message });
        }

        return res.status(502).json({
            success: false,
            error: mailErr.userMessage || 'Failed to send reset email.'
        });
    }
});

app.post('/api/auth/reset-password', async (req, res) => {
    const resolvedEmail = resolveResetEmail(req.body.email);
    const otp = cleanInput(req.body.otp, 10);
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';

    if (!otp || !newPassword) {
        return res.status(400).json({ success: false, error: 'All fields are required.' });
    }
    const resetPolicyError = validatePasswordPolicy(newPassword, null, null);
    if (resetPolicyError) {
        return res.status(400).json({ success: false, error: resetPolicyError });
    }

    const rate = await consumeRateLimit(authVerifyBuckets, `resetv:${getClientIp(req)}`, 8, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Too many reset attempts. Please wait ${rate.waitSec}s.`
        });
    }

    if (!resolvedEmail) {
        return res.status(400).json({ success: false, error: 'Invalid or expired reset code.' });
    }

    try {
        await ensureUsersTable();
        const check = await verifyAndClaimOtp(resolvedEmail, 'reset', otp);
        if (!check.ok) {
            return res.status(400).json({ success: false, error: check.error });
        }

        const newHash = hashPassword(newPassword);
        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`UPDATE users SET password_hash = ${newHash} WHERE LOWER(email) = LOWER(${resolvedEmail}) AND provider <> 'github'`
        ]);

        return res.json({ success: true, message: 'Passkey updated successfully! You can now sign in.' });
    } catch (err) {
        logFlow('ERROR', 'RESET_PASSWORD_FAILED', { code: err.code || null, message: err.message });
        return res.status(500).json({ success: false, error: 'Failed to reset password.' });
    }
});

// The legacy form-based /login route was removed: it issued a session token on
// a username/password match alone, skipping the 2FA step that every other
// sign-in path enforces. Use /api/auth/login + /api/auth/login-verify.

// Database Indexes & Expired OTP Cleanup
let areIndexesCreated = false;
async function ensureDatabaseIndexesAndCleanup() {
    await ensureUsersTable();
    if (!areIndexesCreated) {
        await sql`CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username))`;
        await sql`CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email))`;
        await sql`CREATE INDEX IF NOT EXISTS idx_scan_logs_owner_time ON scan_logs (LOWER(owner_username), scanned_at DESC)`;
        await sql`CREATE INDEX IF NOT EXISTS idx_auth_otps_expires ON auth_otps (expires_at)`;
        areIndexesCreated = true;
    }
    await runRlsBatch('__SYSTEM_AUTH__', () => [
        sql`DELETE FROM auth_otps WHERE expires_at <= NOW()`
    ]);
    try {
        await sql`DELETE FROM rate_limits WHERE updated_at < NOW() - INTERVAL '1 day'`;
    } catch (e) { /* table is created lazily on first use */ }
}

// ============================================================================
// 7. Dashboard & Public Views (HTML with Dynamic Canonical or Negotiated Markdown)
// ============================================================================
app.get(['/dashboard', '/reports', '/cli', '/about', '/project', '/profile'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Accept');

    if (req.path !== '/profile' && wantsMarkdown(req)) {
        const md = ROUTE_MARKDOWN_MAP[req.path] || ROUTE_MARKDOWN_MAP['/dashboard'];
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        return res.status(200).send(md);
    }

    // Each route now carries its own title, description, H1, canonical and
    // breadcrumb instead of six URLs sharing one set of metadata.
    const html = fillSeoTokens(DASHBOARD_HTML_CONTENT, req.path);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(html);
});

// ============================================================================
// 7b. Help & Guides (AEO/GEO answer pages)
// ============================================================================
function helpPageShell({ title, description, canonical, jsonLd, bodyHtml }) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="robots" content="index,follow" />
  <link rel="canonical" href="${canonical}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${canonical}" />
  <meta property="og:image" content="${SEO.SITE.image}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <link rel="icon" type="image/svg+xml" href="/logo.svg" />
  ${jsonLd}
  <link rel="stylesheet" href="/css/site-kinetic.css?v=1" />
  <script src="/js/kinetic.js?v=1" defer></script>
</head>
<body class="k-doc">
  <main>
    <div class="k-bar">
      <a class="k-mark" href="/">TriScout</a>
      <a href="/help">All guides</a>
    </div>
    ${bodyHtml}
    <div class="k-foot">
      <span>TriScout v2.4</span>
      <span><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span>
    </div>
  </main>
</body>
</html>`;
}

app.get('/help', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const meta = SEO.PAGES['/help'];
    const items = SEO.HELP_ARTICLES.map((a) => `<li class="mb-3">
        <a href="${SEO.helpPath(a.slug)}" class="text-[#7ce0ff] hover:underline text-sm">${escapeHtml(a.question)}</a>
      </li>`).join('');

    const bodyHtml = `<h1 class="text-xl sm:text-2xl font-bold text-white mb-2"><span class="k-mask"><span>${escapeHtml(meta.h1)}</span></span></h1>
    <p class="text-sm text-[#bae0ff] mb-6">Short, direct answers to the questions people ask before running a passive security scan.</p>
    <ul class="list-disc pl-5 text-sm leading-relaxed">${items}</ul>`;

    const jsonLd = jsonLdBlock(
        SEO.breadcrumbSchema([{ name: 'Home', path: '/' }, { name: 'Help & Guides', path: '/help' }])
    );

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(helpPageShell({
        title: meta.title,
        description: meta.description,
        canonical: SEO.SITE.origin + '/help',
        jsonLd,
        bodyHtml
    }));
});

app.get('/help/:slug', (req, res) => {
    const article = SEO.HELP_ARTICLES.find((a) => a.slug === req.params.slug);
    if (!article) {
        return res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8').send(
            renderLegalHtml('404 Not Found', '404 // Guide Not Found', [
                { label: 'Status', text: 'That guide does not exist.' },
                { label: 'Navigation', text: 'Browse all guides at /help.' }
            ], '/404')
        );
    }

    res.setHeader('Cache-Control', 'public, max-age=3600');
    const canonical = SEO.SITE.origin + SEO.helpPath(article.slug);
    const title = `${article.question} — TriScout`;

    const sections = article.sections.map((sec) => `
      <h2 class="text-base font-bold text-white mt-6 mb-2">${escapeHtml(sec.heading)}</h2>
      <p class="text-sm text-[#bae0ff] leading-relaxed">${escapeHtml(sec.body)}</p>`).join('');

    const faq = article.faq.map((f) => `
      <div class="mt-4">
        <h3 class="text-sm font-bold text-[#7ce0ff]">${escapeHtml(f.q)}</h3>
        <p class="text-sm text-[#bae0ff] leading-relaxed mt-1">${escapeHtml(f.a)}</p>
      </div>`).join('');

    const bodyHtml = `<h1 class="text-lg sm:text-xl font-bold text-white mb-3"><span class="k-mask"><span>${escapeHtml(article.question)}</span></span></h1>
    <p class="text-sm text-[#e6f3ff] leading-relaxed border-l-2 border-[#39ff88] pl-3">${escapeHtml(article.answer)}</p>
    ${sections}
    <h2 class="text-base font-bold text-white mt-8 mb-2">Questions</h2>
    ${faq}
    <p class="text-[11px] text-[#bae0ff]/70 mt-6">Updated ${escapeHtml(SEO.HELP_DATE)}</p>
    <p class="text-sm mt-4"><a href="${article.related.href}" class="text-[#39ff88] hover:underline">${escapeHtml(article.related.label)} &rarr;</a></p>`;

    const jsonLd = jsonLdBlock(
        SEO.breadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Help & Guides', path: '/help' },
            { name: article.question, path: SEO.helpPath(article.slug) }
        ]),
        SEO.faqSchema(article.faq)
    );

    // Six guides that only the index links to are six orphans. Linking each one
    // to two others is what makes them a set a crawler can walk.
    const related = SEO.HELP_ARTICLES
        .filter((a) => a.slug !== article.slug)
        .slice(0, 2)
        .map((a) => `<li><a href="${SEO.helpPath(a.slug)}">${escapeHtml(a.question)}</a></li>`)
        .join('');

    const articleHtml = `${bodyHtml}
    <h2>Related</h2>
    <ul>${related}</ul>
    <p><a href="/help">All guides</a></p>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(helpPageShell({
        title,
        description: article.answer.slice(0, 155),
        canonical,
        jsonLd,
        bodyHtml: articleHtml
    }));
});

// ============================================================================
// 8. Passive Target Scanner Engine (Hardened SSRF Guardrails)
// ============================================================================
const scanCache = new Map();
const CACHE_TTL = 60 * 1000;
const MAX_CACHE_SIZE = 1000;

async function checkScanRateLimit(userKey) {
    return consumeRateLimit(scanBuckets, userKey, 10, 60000);
}

const { isPrivateIp, safeHttpAgent, safeHttpsAgent, assertPublicTarget } = require('./lib/ssrf.js');

function maskLeakedSecrets(rawHtml) {
    const matches = rawHtml.match(secretRegex);
    if (!matches || matches.length === 0) return { found: false, count: 0, maskedSamples: [] };
    const maskedSamples = matches.slice(0, 3).map((k) => {
        if (k.length <= 10) return '***REDACTED_KEY***';
        return `${k.slice(0, 4)}...[REDACTED]...${k.slice(-3)}`;
    });
    return { found: true, count: matches.length, maskedSamples };
}

app.post('/api/scan-headers', requireHTTPAuth, async (req, res) => {
    const currentOperator = req.user && req.user.user ? req.user.user : 'anonymous';
    const scanStartedAt = Date.now();

    const rateStatus = await checkScanRateLimit(currentOperator);
    if (!rateStatus.allowed) {
        return res.status(429).json({
            success: false,
            error: `Scanner rate limit exceeded! Wait ${rateStatus.waitSec}s before scanning again.`
        });
    }

    let target = cleanInput(req.body.target, 512);
    if (!target) return res.status(400).json({ success: false, error: 'Target URL is required' });
    if (!target.startsWith('http://') && !target.startsWith('https://')) target = 'https://' + target;

    if (scanCache.has(target)) {
        const cached = scanCache.get(target);
        if (Date.now() - cached.timestamp < CACHE_TTL) {
            return res.json({ success: true, report: cached.report, score: cached.score, checks: cached.checks, _bolt_cached: true });
        }
        scanCache.delete(target);
    }

    try {
        const parsedUrl = new URL(target);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return res.status(400).json({ success: false, error: 'Only HTTP and HTTPS protocols are permitted.' });
        }
        const hostname = parsedUrl.hostname;
        const resolved = await dns.promises.lookup(hostname, { all: true });
        if (!resolved || resolved.length === 0 || resolved.some((r) => isPrivateIp(r.address))) {
            return res.status(403).json({ success: false, error: 'Ethical Guardrail: Scanning internal or private network resources is strictly prohibited.' });
        }
    } catch (e) {
        return res.status(400).json({ success: false, error: 'Invalid URL format or host resolution failed' });
    }

    try {
        const response = await axios.get(target, {
            timeout: 10000,
            maxRedirects: 0,
            validateStatus: () => true,
            maxContentLength: 5 * 1024 * 1024,
            maxBodyLength: 5 * 1024 * 1024,
            httpAgent: safeHttpAgent,
            httpsAgent: safeHttpsAgent,
            headers: {
                'User-Agent': 'TriScout-Ethical-Passive-Scanner/2.4 (+https://triscout.quarry.dpdns.org)',
                'Origin': 'https://unauthorized-origin-probe.example'
            }
        });
        const headers = response.headers;
        const htmlBody = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);

        const titleMatch = htmlBody.match(titleRegex);
        const pageTitle = titleMatch ? cleanInput(titleMatch[1], 80) : 'Untitled Document';
        const scriptCount = (htmlBody.match(scriptRegex) || []).length;
        const formCount = (htmlBody.match(formRegex) || []).length;
        const insecureForms = insecureFormRegex.test(htmlBody);

        let report = `--- ETHICAL PASSIVE WEB SCRAPER & SECURITY AUDIT FOR: ${target} ---\n`;
        report += `[i] Scraped Page Title: ${pageTitle}\n`;
        report += `[i] DOM Surface: ${scriptCount} Script(s), ${formCount} Form(s), HTTP Status ${response.status}\n\n`;

        let score = 100;
        const checks = [];

        if (htmlBody.includes('Stack trace:') || errorLeakRegex.test(htmlBody)) {
            report += `[!] Safe Error & Rollback: CRITICAL (Raw Stack Trace or DB Rollback Error Exposed!)\n`;
            score -= 20;
            checks.push({ name: 'Safe Error & Rollback', status: 'CRITICAL', category: 'Error Leak', impact: '-20 pts', detail: 'Target website exposes raw stack traces, SQL errors, or failed transaction rollback logs.' });
        } else {
            report += `[+] Safe Error & Rollback: SECURE (No raw error or rollback leaks)\n`;
            checks.push({ name: 'Safe Error & Rollback', status: 'SECURE', category: 'Error Leak', impact: '0 pts', detail: 'Target safely handles errors without leaking stack traces or DB rollback states.' });
        }

        const keyAudit = maskLeakedSecrets(htmlBody);
        if (keyAudit.found) {
            report += `[!] No Leaked Keys: CRITICAL (${keyAudit.count} Exposed API Key(s) detected: ${keyAudit.maskedSamples.join(', ')})\n`;
            score -= 25;
            checks.push({ name: 'No Leaked Keys', status: 'CRITICAL', category: 'Credentials', impact: '-25 pts', detail: `Found ${keyAudit.count} exposed API key/token(s) in target HTML (${keyAudit.maskedSamples.join(', ')}).` });
        } else {
            report += `[+] No Leaked Keys: SECURE (Zero exposed keys in source)\n`;
            checks.push({ name: 'No Leaked Keys', status: 'SECURE', category: 'Credentials', impact: '0 pts', detail: 'No exposed API keys or secret tokens found in target page source.' });
        }

        const acao = headers['access-control-allow-origin'];
        if (acao === '*' || acao === 'https://unauthorized-origin-probe.example') {
            report += `[!] Locked Origin (CORS): WARNING (Wildcard or unlocked Origin: ${acao})\n`;
            score -= 10;
            checks.push({ name: 'Locked Origin (CORS)', status: 'WARNING', category: 'Origin Policy', impact: '-10 pts', detail: `Target allows unrestricted cross-origin access (Access-Control-Allow-Origin: ${acao}).` });
        } else {
            report += `[+] Locked Origin (CORS): SECURE (Origin policy locked)\n`;
            checks.push({ name: 'Locked Origin (CORS)', status: 'SECURE', category: 'Origin Policy', impact: '0 pts', detail: 'Target restricts cross-origin access to trusted domains only.' });
        }

        if (headers['cross-origin-opener-policy'] || headers['cross-origin-resource-policy'] || headers['x-frame-options']) {
            report += `[+] Data Isolation: SECURE (Cross-origin/Frame isolation enforced)\n`;
            checks.push({ name: 'Data Isolation', status: 'SECURE', category: 'Isolation', impact: '0 pts', detail: 'Target enforces browser context and frame data isolation.' });
        } else {
            report += `[!] Data Isolation: MISSING (No X-Frame-Options or COOP/CORP isolation headers)\n`;
            score -= 10;
            checks.push({ name: 'Data Isolation', status: 'MISSING', category: 'Isolation', impact: '-10 pts', detail: 'Missing X-Frame-Options and Cross-Origin isolation headers.' });
        }

        const unsafeInlineEvents = unsafeInlineRegex.test(htmlBody);
        if (insecureForms || unsafeInlineEvents) {
            report += `[!] Clean Input & Forms: CRITICAL (Unencrypted HTTP form or unsafe inline input handler!)\n`;
            score -= 15;
            checks.push({ name: 'Clean Input & Forms', status: 'CRITICAL', category: 'Input Sanitization', impact: '-15 pts', detail: 'Target contains unencrypted HTTP <form> actions or unescaped inline JS handlers.' });
        } else {
            report += `[+] Clean Input & Forms: SECURE (${formCount} form(s) audited)\n`;
            checks.push({ name: 'Clean Input & Forms', status: 'SECURE', category: 'Input Sanitization', impact: '0 pts', detail: `Audited ${formCount} form(s); input transport and DOM handlers are clean.` });
        }

        if (headers['x-ratelimit-limit'] || headers['retry-after'] || headers['ratelimit-limit'] || headers['cf-ray']) {
            report += `[+] Rate Limiting: SECURE (Traffic rate limiting / WAF active)\n`;
            checks.push({ name: 'Rate Limiting', status: 'SECURE', category: 'Traffic Defense', impact: '0 pts', detail: 'Target enforces rate-limiting headers or edge WAF protection.' });
        } else {
            report += `[-] Rate Limiting: NOTICE (No public rate-limit header)\n`;
            score -= 5;
            checks.push({ name: 'Rate Limiting', status: 'NOTICE', category: 'Traffic Defense', impact: '-5 pts', detail: 'No explicit rate-limit headers exposed on public response.' });
        }

        const rawCookies = headers['set-cookie'];
        if (Array.isArray(rawCookies) && rawCookies.length > 0) {
            const missingSecurity = rawCookies.some((c) => !/httponly/i.test(c) || !/secure/i.test(c));
            const missingExpiry = rawCookies.some((c) => !/(?:max-age|expires)=/i.test(c));
            if (missingSecurity || missingExpiry) {
                report += `[!] Link & Session Expiry: WARNING (Cookies missing HttpOnly/Secure or Expiration limit)\n`;
                score -= 10;
                checks.push({ name: 'Link & Session Expiry', status: 'WARNING', category: 'Session Lifecycle', impact: '-10 pts', detail: 'Target cookies lack HttpOnly, Secure, or explicit Max-Age/Expires attributes.' });
            } else {
                report += `[+] Link & Session Expiry: SECURE (HttpOnly, Secure & Expiry enforced)\n`;
                checks.push({ name: 'Link & Session Expiry', status: 'SECURE', category: 'Session Lifecycle', impact: '0 pts', detail: 'Target session cookies enforce strict expiration and security flags.' });
            }
        } else {
            report += `[+] Link & Session Expiry: SECURE (Stateless response / No persistent unexpiring cookies)\n`;
            checks.push({ name: 'Link & Session Expiry', status: 'SECURE', category: 'Session Lifecycle', impact: '0 pts', detail: 'Target is stateless on initial load with no insecure persistent cookies.' });
        }

        if (debugLogLeakRegex.test(htmlBody) || headers['x-debug-token'] || headers['x-debug-token-link']) {
            report += `[!] Log Flowing Hygiene: WARNING (Debug logs, profiler headers, or .map files exposed)\n`;
            score -= 5;
            checks.push({ name: 'Log Flowing Hygiene', status: 'WARNING', category: 'Telemetry', impact: '-5 pts', detail: 'Target exposes debug log statements, source maps, or debug profiler headers.' });
        } else {
            report += `[+] Log Flowing Hygiene: SECURE (Production logs isolated)\n`;
            checks.push({ name: 'Log Flowing Hygiene', status: 'SECURE', category: 'Telemetry', impact: '0 pts', detail: 'No debug console streams or source map leaks found in production HTML.' });
        }

        if (headers['x-powered-by']) {
            report += `[!] Server Index & Fingerprint: WARNING (Tech Stack Exposed: ${cleanInput(String(headers['x-powered-by']), 50)})\n`;
            score -= 10;
            checks.push({ name: 'Server Index & Fingerprint', status: 'WARNING', category: 'Fingerprinting', impact: '-10 pts', detail: `Server leaks X-Powered-By (${cleanInput(String(headers['x-powered-by']), 50)}).` });
        } else {
            report += `[+] Server Index & Fingerprint: SECURE\n`;
            checks.push({ name: 'Server Index & Fingerprint', status: 'SECURE', category: 'Fingerprinting', impact: '0 pts', detail: 'Server technology headers and directory indexes are properly hidden.' });
        }

        report += `\n--- DEFENSIVE HTTP SECURITY HEADERS ---\n`;

        if (headers['strict-transport-security']) {
            report += `[+] HSTS (Strict-Transport-Security): SECURE\n`;
            checks.push({ name: 'HSTS Policy', status: 'SECURE', category: 'SSL/TLS', impact: '0 pts', detail: 'Enforces encrypted HTTPS connections against downgrade attacks.' });
        } else {
            report += `[!] HSTS (Strict-Transport-Security): MISSING\n`;
            score -= 10;
            checks.push({ name: 'HSTS Policy', status: 'MISSING', category: 'SSL/TLS', impact: '-10 pts', detail: 'Missing Strict-Transport-Security header.' });
        }

        if (headers['content-security-policy']) {
            report += `[+] CSP (Content-Security-Policy): SECURE\n`;
            checks.push({ name: 'CSP Header', status: 'SECURE', category: 'XSS Defense', impact: '0 pts', detail: 'Content-Security-Policy is active to mitigate XSS injection.' });
        } else {
            report += `[!] CSP (Content-Security-Policy): MISSING\n`;
            score -= 10;
            checks.push({ name: 'CSP Header', status: 'MISSING', category: 'XSS Defense', impact: '-10 pts', detail: 'No Content-Security-Policy defined against script injection.' });
        }

        if (headers['x-content-type-options']) {
            report += `[+] X-Content-Type-Options: SECURE (nosniff)\n`;
            checks.push({ name: 'MIME Sniffing', status: 'SECURE', category: 'Headers', impact: '0 pts', detail: 'Prevents browser MIME-type sniffing (nosniff).' });
        } else {
            report += `[!] X-Content-Type-Options: MISSING\n`;
            score -= 10;
            checks.push({ name: 'MIME Sniffing', status: 'MISSING', category: 'Headers', impact: '-10 pts', detail: 'Missing X-Content-Type-Options: nosniff header.' });
        }

        if (score < 0) score = 0;
        report += `\nOVERALL SECURITY SCORE: ${score}/100`;
        const durationMs = Date.now() - scanStartedAt;

        if (scanCache.size >= MAX_CACHE_SIZE) scanCache.clear();
        scanCache.set(target, { report, score, checks, timestamp: Date.now() });

        try {
            await ensureDatabaseIndexesAndCleanup();
            await runRlsBatch(currentOperator, () => [
                sql`
                    INSERT INTO scan_logs
                        (owner_username, target_url, score, report, findings, duration_ms,
                         confirmed_at, requester_ip, user_agent)
                    VALUES
                        (${currentOperator}, ${target}, ${score}, ${report},
                         ${JSON.stringify(summariseFindings(checks))}::jsonb, ${durationMs},
                         NOW(), ${clientIp(req)}, ${String(req.headers['user-agent'] || '').slice(0, 200)})
                `
            ]);
            logFlow('INFO', 'SCAN_COMPLETED', { operator: currentOperator, target, score });
        } catch (dbErr) {
            logFlow('ERROR', 'RLS_SCAN_LOG_SAVE_FAILED', { operator: currentOperator, message: dbErr.message });
        }

        res.json({ success: true, report, score, checks });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Target unreachable.' });
    }
});

// ============================================================================
// 9. RLS-Protected Scan History (Read + Persist Go Engine Scans)
// ============================================================================
// ============================================================================
// Deep scan — crawl the site and run safe, read-only active probes.
// Requires an authenticated operator and an explicit authorisation tick; every
// probe is a single GET/HEAD/OPTIONS with a canary string, never a payload that
// writes, and the target must resolve to a public address.
// ============================================================================
app.post('/api/deep-scan', requireHTTPAuth, async (req, res) => {
    const operator = req.user && req.user.user ? req.user.user : 'anonymous';

    const rate = await consumeRateLimit(deepScanBuckets, `deep:${operator}`, 5, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Deep scan rate limit reached. Wait ${rate.waitSec}s before trying again.`
        });
    }

    const target = cleanInput(req.body.target, 512);
    if (!target) {
        return res.status(400).json({ success: false, error: 'A target domain is required.' });
    }
    if (req.body.confirm !== true) {
        return res.status(400).json({
            success: false,
            error: 'Confirm that you own this site or have written permission to scan it.'
        });
    }

    try {
        const result = await deepScan(target, { active: req.body.active !== false });
        logFlow('INFO', 'DEEP_SCAN_COMPLETED', {
            operator,
            target,
            score: result.score,
            checks: result.checks.length,
            pages: result.pagesCrawled
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        const message = String(err && err.message ? err.message : 'Deep scan failed.');
        const isGuardrail = /guardrail|private|only http|resolve|not allowed/i.test(message);
        if (!isGuardrail) logFlow('ERROR', 'DEEP_SCAN_FAILED', { operator, target, message });
        return res.status(isGuardrail ? 400 : 502).json({ success: false, error: message });
    }
});

app.get('/api/scan-history', requireHTTPAuth, async (req, res) => {
    try {
        await ensureDatabaseIndexesAndCleanup();
        const username = cleanInput(req.user.user, 100);
        const [history] = await runRlsBatch(username, () => [
            sql`
                SELECT id, target_url AS target, score, scanned_at AS time,
                       duration_ms AS duration, confirmed_at, findings,
                       LAG(score) OVER (PARTITION BY target_url ORDER BY scanned_at) AS prev_score,
                       LAG(findings) OVER (PARTITION BY target_url ORDER BY scanned_at) AS prev_findings
                FROM scan_logs
                WHERE LOWER(owner_username) = LOWER(${username})
                ORDER BY scanned_at DESC
                LIMIT 10
            `
        ]);
        // Each row carries what changed since the previous scan of the same
        // target: the score delta and the findings that appeared or went away.
        const rows = (history || []).map((row) => {
            const diff = diffScan(row.prev_findings, row.findings);
            return {
                id: row.id,
                target: row.target,
                score: row.score,
                time: row.time,
                duration: row.duration,
                confirmedAt: row.confirmed_at,
                scoreDelta: row.prev_score === null || row.prev_score === undefined
                    ? null
                    : row.score - row.prev_score,
                change: diff
            };
        });

        res.json({ success: true, history: rows });
    } catch (err) {
        logFlow('ERROR', 'SCAN_HISTORY_LOAD_FAILED', { message: err.message });
        res.status(500).json({ success: false, error: 'Failed to load protected scan history.' });
    }
});

app.post('/api/scan-history', requireHTTPAuth, async (req, res) => {
    const username = cleanInput(req.user.user, 100);

    const rate = await consumeRateLimit(scanBuckets, `hist:${username}`, 15, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `History save rate limit exceeded. Wait ${rate.waitSec}s.`
        });
    }

    const target = cleanInput(req.body.target, 512);
    const report = cleanInput(req.body.report, 25000);
    const rawScore = Number(req.body.score);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 0;

    if (!target || !report) {
        return res.status(400).json({ success: false, error: 'Target and report are required.' });
    }

    try {
        await ensureDatabaseIndexesAndCleanup();
        await runRlsBatch(username, () => [
            sql`
                INSERT INTO scan_logs
                    (owner_username, target_url, score, report, findings, duration_ms,
                     confirmed_at, requester_ip, user_agent)
                VALUES
                    (${username}, ${target}, ${score}, ${report},
                     ${JSON.stringify(summariseFindings(Array.isArray(req.body.checks) ? req.body.checks : null))}::jsonb,
                     ${Number.isFinite(Number(req.body.durationMs)) ? Number(req.body.durationMs) : null},
                     NOW(), ${clientIp(req)}, ${String(req.headers['user-agent'] || '').slice(0, 200)})
            `
        ]);
        logFlow('INFO', 'GO_SCAN_HISTORY_SAVED', { operator: username, target, score });
        res.status(201).json({ success: true });
    } catch (err) {
        logFlow('ERROR', 'SCAN_HISTORY_SAVE_FAILED', { operator: username, message: err.message });
        res.status(500).json({ success: false, error: 'Failed to save scan log.' });
    }
});

// ============================================================================
// 10. Email Report Relay (Rate-Limited)
// ============================================================================
app.post('/api/send-report', requireHTTPAuth, async (req, res) => {
    const operator = cleanInput(req.user.user, 100);
    const rate = await consumeRateLimit(reportBuckets, `report:${operator}`, 5, 60000);
    if (!rate.allowed) {
        return res.status(429).json({
            success: false,
            error: `Report email rate limit exceeded. Wait ${rate.waitSec}s.`
        });
    }

    const target = cleanInput(req.body.target, 512);
    const reportData = cleanReportText(req.body.reportData, 25000);
    const emailTo = cleanInput(req.body.emailTo, 254);
    if (!target || !emailTo) return res.status(400).json({ success: false, error: 'Missing information.' });
    if (!emailRegex.test(emailTo)) return res.status(400).json({ success: false, error: 'Invalid recipient email address.' });

    const checks = Array.isArray(req.body.checks) ? req.body.checks.slice(0, 60).map((c) => ({
        name: cleanInput(c && c.name, 120),
        status: cleanInput(c && c.status, 20).toUpperCase(),
        detail: cleanReportText(c && c.detail, 600),
        fix: cleanReportText(c && c.fix, 600)
    })) : undefined;
    const score = Number.isFinite(Number(req.body.score)) ? Number(req.body.score) : undefined;

    if (!reportData && !(checks && checks.length)) {
        return res.status(400).json({ success: false, error: 'Run a scan before sending a report.' });
    }

    try {
        const email = buildReportEmail({
            target,
            score,
            checks,
            reportText: reportData,
            generatedAt: new Date().toISOString(),
            operator: operator
        });
        await sendTriScoutEmail({
            to: emailTo,
            subject: email.subject,
            text: email.text,
            html: email.html
        }, { logger: logFlow });
        return res.json({ success: true, message: 'Email sent successfully' });
    } catch (mailErr) {
        return res.status(502).json({
            success: false,
            error: mailErr.userMessage || 'Internal Email Service Error.'
        });
    }
});

// ============================================================================
// 11. GitHub OAuth (CSRF State Cookie + Bounded Timeouts + Safe Token Serialization)
// ============================================================================
const OAUTH_STATE_COOKIE = 'triscout_oauth_state';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function getSafeOAuthRedirectUri(req) {
    const rawHost = String(req.headers.host || '').toLowerCase();
    const isAllowed = ALLOWED_OAUTH_HOSTS.has(rawHost) || rawHost.endsWith('.vercel.app');
    const safeHost = isAllowed ? rawHost : 'triscout.quarry.dpdns.org';
    const proto = safeHost.startsWith('localhost') || safeHost.startsWith('127.0.0.1') ? 'http' : 'https';
    return `${proto}://${safeHost}/api/auth/github/callback`;
}

function createOAuthState() {
    const nonce = crypto.randomBytes(16).toString('hex');
    const ts = String(Date.now());
    const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${nonce}.${ts}`).digest('hex');
    return `${nonce}.${ts}.${sig}`;
}

function verifyOAuthState(queryState, cookieState) {
    if (typeof queryState !== 'string' || typeof cookieState !== 'string') return false;
    if (!safeEqualStrings(queryState, cookieState)) return false;

    const parts = queryState.split('.');
    if (parts.length !== 3) return false;
    const [nonce, tsStr, sig] = parts;
    const ts = Number(tsStr);
    if (!nonce || !Number.isFinite(ts) || Date.now() - ts > OAUTH_STATE_TTL_MS || Date.now() < ts - 60000) {
        return false;
    }

    const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${nonce}.${tsStr}`).digest('hex');
    return safeEqualStrings(sig, expectedSig);
}

app.get('/api/auth/github', (req, res) => {
    if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
        logFlow('ERROR', 'GITHUB_OAUTH_UNCONFIGURED', {});
        return res.status(503).send('<h3 style="color:red; text-align:center;">[!] GITHUB OAUTH IS NOT CONFIGURED ON SERVER. <a href="/">BACK</a></h3>');
    }

    const redirectUri = getSafeOAuthRedirectUri(req);
    const isHttps = redirectUri.startsWith('https://');
    const state = createOAuthState();

    const cookieFlags = [
        `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}`,
        'HttpOnly',
        'SameSite=Lax',
        'Path=/api/auth/github',
        'Max-Age=600',
        ...(isHttps ? ['Secure'] : [])
    ].join('; ');

    res.setHeader('Set-Cookie', cookieFlags);
    res.redirect(
        `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(GITHUB_CLIENT_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=read:user&state=${encodeURIComponent(state)}`
    );
});

app.get('/api/auth/github/callback', async (req, res) => {
    const redirectUri = getSafeOAuthRedirectUri(req);
    const isHttps = redirectUri.startsWith('https://');

    // Always clear one-time OAuth state cookie
    res.setHeader(
        'Set-Cookie',
        `${OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/github; Max-Age=0${isHttps ? '; Secure' : ''}`
    );

    const { code, state, error: oauthError } = req.query;
    if (oauthError) {
        logFlow('WARN', 'GITHUB_OAUTH_DENIED', { oauthError: String(oauthError).slice(0, 64) });
        return res.status(400).send(`<h3 style="color:red; text-align:center;">[!] GITHUB SIGN-IN CANCELLED (${escapeHtml(oauthError)}). <a href="/">RETRY</a></h3>`);
    }

    const cookies = parseCookies(req);
    if (!verifyOAuthState(String(state || ''), cookies[OAUTH_STATE_COOKIE])) {
        logFlow('WARN', 'GITHUB_OAUTH_INVALID_STATE', {});
        return res.status(403).send('<h3 style="color:red; text-align:center;">[!] INVALID OR EXPIRED OAUTH STATE. <a href="/">RETRY</a></h3>');
    }

    if (!code || typeof code !== 'string') return res.status(400).send('No code provided');

    try {
        const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({
                client_id: GITHUB_CLIENT_ID,
                client_secret: GITHUB_CLIENT_SECRET,
                code,
                redirect_uri: redirectUri
            }),
            signal: AbortSignal.timeout(8000)
        });
        const tokenData = await tokenResponse.json();
        if (!tokenData.access_token) {
            logFlow('ERROR', 'GITHUB_TOKEN_EXCHANGE_FAILED', {
                error: tokenData.error || null
            });
            return res.status(401).send('<h3 style="color:red; text-align:center;">[!] GITHUB TOKEN EXCHANGE FAILED. <a href="/">RETRY</a></h3>');
        }

        const userResponse = await fetch('https://api.github.com/user', {
            headers: { 'Authorization': `Bearer ${tokenData.access_token}`, 'User-Agent': 'TriScout-App' },
            signal: AbortSignal.timeout(8000)
        });
        const userData = await userResponse.json();
        if (!userData || !userData.login) {
            return res.status(401).send('<h3 style="color:red; text-align:center;">[!] GITHUB PROFILE FETCH FAILED. <a href="/">RETRY</a></h3>');
        }

        await ensureDatabaseIndexesAndCleanup();
        await runRlsBatch('__SYSTEM_AUTH__', () => [
            sql`
                INSERT INTO users (username, username_hash, username_lookup, display_name, avatar_url, provider, is_verified, last_login)
                VALUES (${userData.login}, ${hashSecret(userData.login)}, ${blindIndex(userData.login, USERNAME_PEPPER)}, ${userData.login}, ${userData.avatar_url}, 'github', TRUE, NOW())
                ON CONFLICT (username) DO UPDATE
                SET avatar_url = EXCLUDED.avatar_url,
                    last_login = NOW(),
                    username_hash = COALESCE(users.username_hash, EXCLUDED.username_hash),
                    username_lookup = COALESCE(users.username_lookup, EXCLUDED.username_lookup),
                    display_name = COALESCE(users.display_name, EXCLUDED.display_name)
            `
        ]);

        const token = signAuthToken({
            user: userData.login,
            avatar: userData.avatar_url,
            provider: 'github'
        });
        // The token is handed to an external script, not an inline one: the CSP
        // forbids inline scripts, and putting it in the URL would leak it into
        // history and Referer headers.
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex,nofollow" />
  <title>Signing in — TriScout</title>
  <link rel="icon" type="image/svg+xml" href="/logo.svg" />
  <script src="/js/oauth-callback.js" data-token="${escapeHtml(token)}"></script>
</head>
<body style="margin:0;background:#0d2850;color:#e6f3ff;font-family:ui-monospace,monospace;min-height:100vh;display:flex;align-items:center;justify-content:center">
  <p style="text-align:center">
    Signing you in&hellip;<br />
    <noscript>JavaScript is required to finish sign-in. <a href="/" style="color:#39ff88">Return to sign in</a>.</noscript>
  </p>
</body>
</html>`);
    } catch (error) {
        logFlow('ERROR', 'GITHUB_OAUTH_CALLBACK_FAILED', { message: error.message });
        res.status(500).send('<h3 style="color:red; text-align:center;">[!] OAUTH FAILURE. <a href="/">RETRY</a></h3>');
    }
});

// ============================================================================
// 12. Account Deletion (Atomic RLS Transaction)
// ============================================================================
app.post('/api/account/delete', requireHTTPAuth, async (req, res) => {
    try {
        await ensureDatabaseIndexesAndCleanup();
        const username = cleanInput(req.user.user, 100);

        await runRlsBatch(username, () => [
            sql`DELETE FROM scan_logs WHERE LOWER(owner_username) = LOWER(${username})`,
            sql`DELETE FROM users WHERE username_lookup = ${blindIndex(username, USERNAME_PEPPER)}`
        ]);

        res.json({
            success: true,
            message: 'RLS & Transaction Verified: Your account and all associated scan logs have been permanently deleted.'
        });
    } catch (err) {
        logFlow('ERROR', 'ACCOUNT_DELETE_FAILED', { message: err.message });
        res.status(500).json({ success: false, error: 'Failed to delete account data (Transaction rolled back safely).' });
    }
});

// ============================================================================
// 13. Friendly 404 & Global Error Middleware
// ============================================================================
app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ success: false, error: 'API endpoint not found.' });
    }
    res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8').send(
        renderLegalHtml('404 Not Found', '404 // Route Not Found', [
            { label: 'Status', text: 'The requested page does not exist on TriScout.' },
            { label: 'Navigation', text: 'Return to the main console at https://triscout.quarry.dpdns.org/.' }
        ], '/404')
    );
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    logFlow('ERROR', 'UNHANDLED_EXPRESS_ERROR', { path: req.path, method: req.method, message: err.message });
    if (res.headersSent) return next(err);
    if (req.path.startsWith('/api/')) {
        return res.status(err.status || 500).json({ success: false, error: 'Internal server error.' });
    }
    res.status(err.status || 500).setHeader('Content-Type', 'text/html; charset=utf-8').send(
        renderLegalHtml('Server Error', '500 // Unexpected Error', [
            { label: 'Status', text: 'An unexpected error occurred while processing your request.' },
            { label: 'Recovery', text: 'Please return to the main console and try again.' }
        ])
    );
});

module.exports = app;

// ---------------------------------------------------------------------------
// Local / container entrypoint. On Vercel the platform imports the exported
// app and handles the listener itself, so only start one when this file is
// executed directly (`npm start`, `node web_dashboard/server.js`).
// ---------------------------------------------------------------------------
if (require.main === module) {
    const port = Number(process.env.PORT) || 3000;
    app.listen(port, () => {
        logFlow('INFO', 'SERVER_STARTED', { port, url: `http://localhost:${port}` });
        console.log(`TriScout TAC-OPS console listening on http://localhost:${port}`);
    });
}
