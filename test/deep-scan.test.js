/**
 * Deep scan tests.
 *
 * A deliberately insecure fixture site runs on loopback. The SSRF guard is
 * stubbed for this file only (the real guard refuses loopback), so the scanner
 * can be pointed at the fixture. test/ssrf.test.js covers the guard itself.
 */
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const path = require('path');

// --- stub the SSRF guard before the scanner is loaded -----------------------
const ssrfPath = require.resolve('../web_dashboard/lib/ssrf.js');
require.cache[ssrfPath] = {
    id: ssrfPath,
    filename: ssrfPath,
    loaded: true,
    exports: {
        assertPublicTarget: async (raw) => {
            const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
            return { url, ips: ['127.0.0.1'] };
        },
        isPrivateIp: () => false,
        safeHttpAgent: undefined,
        safeHttpsAgent: undefined
    }
};

const { deepScan } = require('../web_dashboard/scanner/deep-scan.js');

function buildFixture() {
    const app = express();

    const page = (title, extra = '') => `<!doctype html><html><head><title>${title}</title></head>
<body>
<img src="http://insecure.example/banner.png" alt="banner">
<a href="/about">About</a>
${extra}
</body></html>`;

    // open redirect on the home page parameters
    app.use((req, res, next) => {
        const target = req.query.next || req.query.url || req.query.redirect;
        if (target && /^https?:/i.test(String(target))) return res.redirect(String(target));
        next();
    });

    app.get('/', (req, res) => {
        res.setHeader('Set-Cookie', 'sid=abc123; Path=/');
        if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', '*');
        const probe = req.query.triscout_probe || '';
        // deliberate reflected-XSS shape: the parameter lands inside a script
        res.send(page('Fixture home', `<script>var q = "${probe}";</script>`));
    });

    app.get('/about', (req, res) => res.send(page('Fixture about')));
    app.get('/.env', (req, res) => res.type('text/plain').send('SECRET_KEY=abc123\nDB_PASSWORD=hunter2\n'));
    app.get('/uploads/', (req, res) => res.send('<html><head><title>Index of /uploads</title></head><body>files</body></html>'));
    app.options('/', (req, res) => {
        res.setHeader('Allow', 'GET, HEAD, POST, TRACE');
        res.sendStatus(204);
    });
    app.get('/redirect', (req, res) => res.redirect(req.query.next || '/'));

    // error leakage on anything else
    app.use((req, res) => {
        res.status(404).send('<pre>Error: not found\n    at handler (/app/server.js:12:34)</pre>');
    });

    return app;
}

let server;
let origin;

test.before(async () => {
    await new Promise((resolve) => {
        server = buildFixture().listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

function byName(result, name) {
    return result.checks.find((c) => c.name === name);
}

test('crawls more than the home page', async () => {
    const result = await deepScan(origin);
    assert.ok(result.pagesCrawled >= 2, `expected at least 2 pages, got ${result.pagesCrawled}`);
    assert.ok(result.pages.some((p) => p.url.endsWith('/about')), 'the /about link should be crawled');
});

test('finds an exposed .env file', async () => {
    const result = await deepScan(origin);
    const exposed = byName(result, 'Exposed files');
    assert.strictEqual(exposed.status, 'CRITICAL');
    assert.match(exposed.detail, /\.env/);
});

test('flags a wildcard CORS policy', async () => {
    const result = await deepScan(origin);
    const cors = byName(result, 'CORS policy');
    assert.strictEqual(cors.status, 'WARNING');
    assert.match(cors.detail, /\*/);
});

test('flags TRACE in the advertised methods', async () => {
    const result = await deepScan(origin);
    const methods = byName(result, 'HTTP methods');
    assert.strictEqual(methods.status, 'WARNING');
    assert.match(methods.detail, /TRACE/);
});

test('flags a parameter reflected inside a script block', async () => {
    const result = await deepScan(origin);
    const reflected = byName(result, 'Reflected input');
    assert.strictEqual(reflected.status, 'CRITICAL');
    assert.match(reflected.detail, /script/i);
});

test('flags an open redirect', async () => {
    const result = await deepScan(origin);
    const redirect = byName(result, 'Open redirect');
    assert.strictEqual(redirect.status, 'CRITICAL');
});

test('flags stack traces on the error page', async () => {
    const result = await deepScan(origin);
    const leak = byName(result, 'Error page leakage');
    assert.strictEqual(leak.status, 'WARNING');
});

test('flags directory listing, mixed content and the missing HTTPS redirect', async () => {
    const result = await deepScan(origin);
    assert.strictEqual(byName(result, 'Directory listing').status, 'WARNING');
    assert.strictEqual(byName(result, 'Mixed content').status, 'WARNING');
    assert.strictEqual(byName(result, 'HTTPS redirect').status, 'CRITICAL');
});

test('scores the fixture low and names every finding with a fix', async () => {
    const result = await deepScan(origin);
    assert.ok(result.score < 60, `expected a low score, got ${result.score}`);
    assert.ok(['D', 'E'].includes(result.grade), `expected grade D or E, got ${result.grade}`);
    for (const c of result.checks) {
        assert.ok(c.detail, `${c.name} has no detail`);
        assert.ok(c.fix, `${c.name} has no fix`);
        assert.ok(['host', 'code', 'content'].includes(c.whoCanFix), `${c.name} has a bad whoCanFix`);
    }
});

test('passive-only mode skips the active probes', async () => {
    const result = await deepScan(origin, { active: false });
    assert.strictEqual(byName(result, 'Exposed files'), undefined, 'active probe ran in passive mode');
    assert.ok(byName(result, 'CSP'), 'passive header checks should still run');
});
