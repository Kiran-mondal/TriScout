/* ============================================================================
   TriScout deep scan — crawl + safe active probes
   ----------------------------------------------------------------------------
   Passive checks read what the server already sends. Active checks send a
   handful of extra requests to catch what beginners leave open: an exposed
   .env, a wildcard CORS policy, TRACE enabled, a reflected parameter, an open
   redirect, a debug error page.

   Every active probe here is read-only and idempotent: GET / HEAD / OPTIONS
   only, one request each, a unique canary string instead of a real payload, no
   writes, no brute force, no timing or denial-of-service techniques. The target
   must resolve to a public address (see lib/ssrf.js), and the caller must have
   ticked the authorisation box.
   ============================================================================ */
const axios = require('axios');
const crypto = require('crypto');
const { assertPublicTarget, safeHttpAgent, safeHttpsAgent } = require('../lib/ssrf.js');

const MAX_PAGES = 8;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 2 * 1024 * 1024;
const UA = 'TriScout-DeepScan/2.5 (+https://triscout.quarry.dpdns.org; authorised security check)';

// Penalty per status, used for the 0-100 posture grade.
const PENALTY = { CRITICAL: 18, MISSING: 8, WARNING: 5, NOTICE: 2, SECURE: 0 };

const EXPOSED_FILE_PROBES = [
    { path: '/.env', label: '.env file', signature: /^[A-Z0-9_]+=/m, detail: 'An environment file is downloadable. It usually holds API keys and database passwords.' },
    { path: '/.git/HEAD', label: '.git directory', signature: /^ref:\s+refs\//m, detail: 'The Git directory is public, so the full source history can be downloaded.' },
    { path: '/.git/config', label: '.git config', signature: /\[core\]/i, detail: 'Git configuration is public and may name internal remotes.' },
    { path: '/.DS_Store', label: '.DS_Store', signature: /Bud1/, detail: 'A macOS folder index is public and lists file names on the server.' },
    { path: '/wp-config.php.bak', label: 'wp-config backup', signature: /DB_PASSWORD/i, detail: 'A WordPress config backup is downloadable, including database credentials.' }
];

const CRAWL_SKIP = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|json|xml|pdf|zip|woff2?|ttf|mp4|mp3)$/i;

function check(name, category, status, detail, fix, whoCanFix, platformHint, impact) {
    return { name, category, status, impact: impact || (status === 'CRITICAL' ? 'High' : status === 'SECURE' ? 'Low' : 'Medium'), detail, fix, whoCanFix, platformHint: platformHint || null };
}

function detectPlatform(html, headers) {
    const h = headers || {};
    const generator = (html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
    const server = String(h.server || '');
    const powered = String(h['x-powered-by'] || '');

    if (/wordpress/i.test(generator) || /wp-content/i.test(html) || /wp-json/i.test(html)) return 'wordpress';
    if (h['x-shopify-stage'] || /cdn\.shopify\.com/i.test(html)) return 'shopify';
    if (h['x-wix-request-id'] || /static\.wixstatic\.com/i.test(html)) return 'wix';
    if (/squarespace/i.test(html) || h['x-squarespace-request-id']) return 'squarespace';
    if (/webflow/i.test(html) || h['x-wf-request-id']) return 'webflow';
    if (/ghost/i.test(generator)) return 'ghost';
    if (/express/i.test(powered)) return 'express';
    if (/nginx/i.test(server)) return 'nginx';
    if (/cloudflare/i.test(server)) return 'cloudflare';
    return 'unknown';
}

const PLATFORM_HINTS = {
    wix: 'Wix controls headers at the platform level. Contact Wix support or use a connected custom domain with a reverse proxy; most security headers cannot be set from the editor.',
    squarespace: 'Squarespace does not expose custom response headers. Ask support, or front the site with Cloudflare and set the headers there.',
    shopify: 'Shopify sets most headers itself. For extra headers, put Cloudflare in front of the store or ask Shopify Plus support.',
    webflow: 'Webflow allows custom headers only on paid plans with a custom domain; check Site settings, then Publishing.',
    wordpress: 'On WordPress, set headers in your host panel or via a security plugin; avoid editing theme files for this.',
    express: 'In Express, add the header with res.setHeader in your middleware, or use the helmet package.',
    nginx: 'In nginx, add the header inside the server or location block, then reload.',
    cloudflare: 'In Cloudflare, use Rules → Transform Rules → Modify Response Header.',
    unknown: 'Ask your host or builder whether they let you add response headers; otherwise front the site with Cloudflare.'
};

function buildRequest(url, options = {}) {
    return {
        url,
        method: options.method || 'GET',
        timeout: TIMEOUT_MS,
        maxRedirects: 0,
        validateStatus: () => true,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        httpAgent: safeHttpAgent,
        httpsAgent: safeHttpsAgent,
        headers: Object.assign({ 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }, options.headers || {}),
        responseType: 'text',
        transformResponse: [(d) => d]
    };
}

async function fetchPage(url, options) {
    try {
        const res = await axios(buildRequest(url, options));
        return { res, body: typeof res.data === 'string' ? res.data : '' };
    } catch (e) {
        return { res: null, body: '', error: e.message };
    }
}

function sameOriginLinks(html, baseUrl) {
    const origin = new URL(baseUrl).origin;
    const seen = new Set();
    const out = [];
    for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
        let href = m[1].trim();
        if (!href || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) continue;
        let abs;
        try { abs = new URL(href, baseUrl); } catch (e) { continue; }
        if (abs.origin !== origin) continue;
        if (CRAWL_SKIP.test(abs.pathname)) continue;
        abs.hash = '';
        const clean = abs.toString();
        if (seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= MAX_PAGES) break;
    }
    return out;
}

function headerCheck(headerName, label, pagesWith, total, severity, fix, hint, platformHint) {
    if (pagesWith === total) {
        return check(label, 'Headers', 'SECURE', `Present on all ${total} page(s) checked.`, fix, 'host', platformHint);
    }
    const missing = total - pagesWith;
    return check(
        label, 'Headers', severity,
        `Missing on ${missing} of ${total} page(s) checked.`,
        fix, 'host', platformHint
    );
}

async function deepScan(rawTarget, options = {}) {
    const { url, ips } = await assertPublicTarget(rawTarget);
    const active = options.active !== false;
    const canary = 'triscout' + crypto.randomBytes(6).toString('hex');
    const base = url.origin;
    const checks = [];
    const pages = [];

    // ---------- crawl ----------
    const home = await fetchPage(base + '/', {});
    if (!home.res || !home.res.status) {
        throw new Error(home.error ? `Could not reach ${url.hostname}: ${home.error}` : `Could not reach ${url.hostname}.`);
    }
    const homeHtml = home.body || '';
    const platform = detectPlatform(homeHtml, home.res.headers);
    const hint = PLATFORM_HINTS[platform] || PLATFORM_HINTS.unknown;

    const queue = [base + '/', ...sameOriginLinks(homeHtml, base + '/')];
    for (const pageUrl of queue.slice(0, MAX_PAGES)) {
        const page = pageUrl === base + '/' ? home : await fetchPage(pageUrl, {});
        if (!page.res) continue;
        pages.push({ url: pageUrl, status: page.res.status, headers: page.res.headers, body: page.body });
    }

    // ---------- passive checks, aggregated across pages ----------
    const total = pages.length;
    const withHsts = pages.filter((p) => p.headers['strict-transport-security']).length;
    const withCsp = pages.filter((p) => p.headers['content-security-policy']).length;
    const withFrame = pages.filter((p) => p.headers['x-frame-options'] || /frame-ancestors/i.test(String(p.headers['content-security-policy'] || ''))).length;
    const withNosniff = pages.filter((p) => String(p.headers['x-content-type-options'] || '').toLowerCase().includes('nosniff')).length;
    const withReferrer = pages.filter((p) => p.headers['referrer-policy']).length;
    const withPermissions = pages.filter((p) => p.headers['permissions-policy']).length;

    checks.push(headerCheck('Strict-Transport-Security', 'HSTS', withHsts, total, 'MISSING',
        'Send Strict-Transport-Security: max-age=63072000; includeSubDomains after every subdomain serves HTTPS.',
        'host', hint));
    checks.push(headerCheck('Content-Security-Policy', 'CSP', withCsp, total, 'CRITICAL',
        'Start with a report-only policy, remove inline scripts, then enforce. This is the control that limits the damage of an injected script.',
        'host', hint));
    checks.push(headerCheck('X-Frame-Options', 'Clickjacking protection', withFrame, total, 'MISSING',
        'Send X-Frame-Options: DENY, or frame-ancestors in the CSP.', 'host', hint));
    checks.push(headerCheck('X-Content-Type-Options', 'MIME sniffing', withNosniff, total, 'MISSING',
        'Send X-Content-Type-Options: nosniff.', 'host', hint));
    checks.push(headerCheck('Referrer-Policy', 'Referrer policy', withReferrer, total, 'NOTICE',
        'Send Referrer-Policy: strict-origin-when-cross-origin.', 'host', hint));
    checks.push(headerCheck('Permissions-Policy', 'Browser feature policy', withPermissions, total, 'NOTICE',
        'Send Permissions-Policy: camera=(), microphone=(), geolocation=() to switch off features you do not use.',
        'host', hint));

    // ---------- cookies ----------
    const setCookie = [].concat(home.res.headers['set-cookie'] || []);
    if (setCookie.length) {
        const insecure = setCookie.filter((c) => !/;\s*secure/i.test(c) || !/;\s*httponly/i.test(c));
        checks.push(check('Cookie flags', 'Session', insecure.length ? 'WARNING' : 'SECURE',
            insecure.length
                ? `${insecure.length} of ${setCookie.length} cookie(s) are missing Secure or HttpOnly.`
                : `All ${setCookie.length} cookie(s) set Secure and HttpOnly.`,
            'Mark session cookies Secure and HttpOnly, and add SameSite=Lax.', 'code', hint));
    }

    // ---------- server disclosure ----------
    const serverHeader = home.res.headers.server || home.res.headers['x-powered-by'];
    checks.push(check('Version disclosure', 'Fingerprint', serverHeader ? 'NOTICE' : 'SECURE',
        serverHeader ? `The response advertises "${String(serverHeader).slice(0, 60)}".` : 'No server or framework version is advertised.',
        'Remove or genericise the Server and X-Powered-By headers.', 'host', hint));

    // ---------- mixed content ----------
    const mixed = (homeHtml.match(/(?:src|href)=["']http:\/\/[^"']+/gi) || []).length;
    checks.push(check('Mixed content', 'Content', mixed ? 'WARNING' : 'SECURE',
        mixed ? `${mixed} resource(s) are loaded over plain HTTP on an HTTPS page.` : 'No plain-HTTP resources found on the home page.',
        'Load every script, stylesheet and image over HTTPS.', 'code', hint));

    if (!active) {
        return finish({ target: url.toString(), platform, ips, pages, checks, canary });
    }

    // ---------- active probes (read-only) ----------
    const httpsRedirect = await fetchPage(`http://${url.host}/`, {});
    const loc = httpsRedirect.res && httpsRedirect.res.headers.location;
    const redirectsToHttps = Boolean(loc && /^https:\/\//i.test(loc));
    checks.push(check('HTTPS redirect', 'Transport',
        url.protocol === 'https:' && (redirectsToHttps || (httpsRedirect.res && httpsRedirect.res.status >= 400)) ? 'SECURE' : 'CRITICAL',
        url.protocol === 'https:' && redirectsToHttps
            ? 'Plain HTTP redirects to HTTPS.'
            : (url.protocol === 'https:' ? 'The site answers on plain HTTP without redirecting to HTTPS.' : 'The site is served over plain HTTP.'),
        'Redirect all HTTP traffic to HTTPS with a 301 and enable HSTS.', 'host', hint));

    // exposed files
    const exposed = [];
    for (const probe of EXPOSED_FILE_PROBES) {
        const r = await fetchPage(base + probe.path, {});
        if (r.res && r.res.status === 200 && probe.signature.test(r.body || '')) {
            exposed.push(probe);
        }
    }
    checks.push(check('Exposed files', 'Exposure',
        exposed.length ? 'CRITICAL' : 'SECURE',
        exposed.length ? `Downloadable: ${exposed.map((e) => e.path).join(', ')}.` : 'No common sensitive file was downloadable.',
        exposed.length ? exposed.map((e) => e.detail).join(' ') : 'Keep the check in place: this is the file beginners most often leave public.',
        'code', hint));

    // security.txt
    const secTxt = await fetchPage(base + '/.well-known/security.txt', {});
    checks.push(check('security.txt', 'Disclosure',
        secTxt.res && secTxt.res.status === 200 && /contact:/i.test(secTxt.body || '') ? 'SECURE' : 'NOTICE',
        secTxt.res && secTxt.res.status === 200 ? 'security.txt is published.' : 'No /.well-known/security.txt, so researchers have no stated way to report a problem.',
        'Publish /.well-known/security.txt with a Contact line.', 'content', hint));

    // HTTP methods
    const opt = await fetchPage(base + '/', { method: 'OPTIONS' });
    const allow = String((opt.res && opt.res.headers.allow) || '');
    const risky = ['TRACE', 'PUT', 'DELETE'].filter((m) => allow.toUpperCase().includes(m));
    checks.push(check('HTTP methods', 'Methods',
        risky.length ? 'WARNING' : (allow ? 'SECURE' : 'NOTICE'),
        allow ? `Server advertises: ${allow.slice(0, 80)}${risky.length ? ` — including ${risky.join(', ')}` : ''}.` : 'The server did not answer OPTIONS with an Allow header.',
        'Allow only GET, HEAD and POST; disable TRACE, PUT and DELETE at the server or CDN.', 'host', hint));

    // CORS
    const cors = await fetchPage(base + '/', { headers: { Origin: 'https://triscout-canary.example' } });
    const acao = String((cors.res && cors.res.headers['access-control-allow-origin']) || '');
    const reflectsAny = acao === '*' || acao === 'https://triscout-canary.example';
    const acac = String((cors.res && cors.res.headers['access-control-allow-credentials']) || '');
    checks.push(check('CORS policy', 'CORS',
        reflectsAny && acac === 'true' ? 'CRITICAL' : (reflectsAny ? 'WARNING' : 'SECURE'),
        reflectsAny
            ? `A request from an unknown origin was answered with "${acao}"${acac === 'true' ? ' and credentials allowed' : ''}.`
            : 'An unknown origin was not granted access.',
        'Return Access-Control-Allow-Origin only for origins you control, and never with credentials for a wildcard.', 'code', hint));

    // reflected canary
    const reflectUrl = `${base}/?triscout_probe=${canary}`;
    const reflected = await fetchPage(reflectUrl, {});
    const reflectedBody = reflected.body || '';
    const appears = reflectedBody.includes(canary);
    const inScript = appears && new RegExp(`<script[^>]*>[^<]{0,200}${canary}`, 'i').test(reflectedBody);
    const inAttribute = appears && new RegExp(`(?:value|href|src|action)=["'][^"']{0,80}${canary}`, 'i').test(reflectedBody);
    checks.push(check('Reflected input', 'Injection',
        inScript ? 'CRITICAL' : (inAttribute ? 'WARNING' : 'SECURE'),
        !appears
            ? 'A test parameter was not echoed back on the home page.'
            : inScript
                ? 'A test parameter is echoed back inside a script block. That is the shape of a reflected cross-site scripting bug.'
                : inAttribute
                    ? 'A test parameter is echoed back inside an HTML attribute without encoding.'
                    : 'A test parameter is echoed back, but encoded. Review it if the page renders user input.',
        'Encode all output for the context it lands in (HTML, attribute, script, URL), and use a CSP without unsafe-inline.', 'code', hint));

    // open redirect
    const redirectProbe = `${base}/?next=https://triscout-canary.example/&url=https://triscout-canary.example/&redirect=https://triscout-canary.example/`;
    const redir = await fetchPage(redirectProbe, {});
    const redirLoc = String((redir.res && redir.res.headers.location) || '');
    checks.push(check('Open redirect', 'Redirect',
        redirLoc.includes('triscout-canary.example') ? 'CRITICAL' : 'SECURE',
        redirLoc.includes('triscout-canary.example')
            ? `A next/url/redirect parameter sent the browser to an outside site (${redirLoc.slice(0, 80)}).`
            : 'No parameter redirected to an outside site.',
        'Accept only relative paths, or match the destination against an allowlist before redirecting.', 'code', hint));

    // error page leakage
    const missing = await fetchPage(`${base}/triscout-missing-${canary}`, {});
    const errBody = missing.body || '';
    const leak = /(?:at\s+[\w$.]+\s*\([^)]*:\d+:\d+\)|SQL syntax|SQLSTATE|Traceback \(most recent call last\)|Whoops|Fatal error:)/i.test(errBody);
    checks.push(check('Error page leakage', 'Errors',
        leak ? 'WARNING' : (missing.res && missing.res.status === 404 ? 'SECURE' : 'NOTICE'),
        leak
            ? 'A missing page returns a stack trace or database error, which reveals internals.'
            : `A missing page answered ${missing.res ? missing.res.status : 'nothing'} without leaking internals.`,
        'Return a plain 404 page in production and log the detail server-side instead.', 'code', hint));

    // directory listing
    let listing = false;
    for (const dir of ['/uploads/', '/images/', '/assets/']) {
        const d = await fetchPage(base + dir, {});
        if (d.res && d.res.status === 200 && /<title>\s*Index of \/|<h1>\s*Index of \//i.test(d.body || '')) { listing = true; break; }
    }
    checks.push(check('Directory listing', 'Exposure',
        listing ? 'WARNING' : 'SECURE',
        listing ? 'At least one directory lists its contents.' : 'No directory listing found on the usual paths.',
        'Turn directory indexes off (autoindex off in nginx, Options -Indexes in Apache).', 'host', hint));

    // robots + sitemap
    const robots = await fetchPage(base + '/robots.txt', {});
    checks.push(check('robots.txt', 'Crawlability',
        robots.res && robots.res.status === 200 ? 'SECURE' : 'NOTICE',
        robots.res && robots.res.status === 200 ? 'robots.txt is published.' : 'No robots.txt.',
        'Publish /robots.txt and point it at your sitemap.', 'content', hint));

    const sitemap = await fetchPage(base + '/sitemap.xml', {});
    checks.push(check('sitemap.xml', 'Crawlability',
        sitemap.res && sitemap.res.status === 200 ? 'SECURE' : 'NOTICE',
        sitemap.res && sitemap.res.status === 200 ? 'sitemap.xml is published.' : 'No sitemap.xml.',
        'Publish /sitemap.xml so search engines can find every page.', 'content', hint));

    return finish({ target: url.toString(), platform, ips, pages, checks, canary });
}

function finish({ target, platform, ips, pages, checks, canary }) {
    const penalty = checks.reduce((sum, c) => sum + (PENALTY[c.status] || 0), 0);
    const score = Math.max(0, Math.min(100, 100 - penalty));
    const counts = checks.reduce((acc, c) => { acc[c.status] = (acc[c.status] || 0) + 1; return acc; }, {});
    const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 55 ? 'D' : 'E';

    return {
        target,
        platform,
        resolvedIps: ips,
        pages: pages.map((p) => ({ url: p.url, status: p.status })),
        pagesCrawled: pages.length,
        checks,
        counts,
        score,
        grade,
        canary,
        scannedAt: new Date().toISOString(),
        summary: `${checks.length} checks across ${pages.length} page(s) — ${counts.CRITICAL || 0} critical, ${counts.WARNING || 0} warning, ${counts.MISSING || 0} missing. Grade ${grade} (${score}/100).`
    };
}

module.exports = { deepScan, detectPlatform, MAX_PAGES, PLATFORM_HINTS };
