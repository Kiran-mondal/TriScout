/**
 * GET /api/scan-history returns more than a list of scores now: each row carries
 * what changed since the previous scan of the same target. The comparison is
 * done in SQL (LAG) and finished in JS, so this drives the real route with a
 * stubbed database to prove the shape that reaches the browser.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const jwt = require('jsonwebtoken');

const SECRET = 'y'.repeat(40);
process.env.JWT_SECRET = SECRET;
process.env.DATABASE_URL = 'postgresql://u:p@db.example.neon.tech/db';

const ROWS = [
    {
        id: 2, target: 'demo.triscout.dev', score: 72, time: '2026-12-17T14:32:00Z',
        duration: 4100, confirmed_at: '2026-12-17T14:31:00Z',
        findings: [{ name: 'HSTS not sent', status: 'MISSING', category: 'Headers' }],
        prev_score: 61,
        prev_findings: [
            { name: 'HSTS not sent', status: 'MISSING', category: 'Headers' },
            { name: 'CSP missing', status: 'CRITICAL', category: 'Headers' }
        ]
    },
    {
        id: 1, target: 'demo.triscout.dev', score: 61, time: '2026-12-09T16:20:00Z',
        duration: null, confirmed_at: null, findings: null, prev_score: null, prev_findings: null
    }
];

function makeSqlStub() {
    const tag = (strings, ...values) => {
        const text = strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), '');
        if (/FROM scan_logs/i.test(text)) return Promise.resolve(ROWS);
        return Promise.resolve([]);
    };
    tag.query = (text, values) => { queries.push({ text, values }); return Promise.resolve([]); };
    tag.transaction = async (qs) => {
        const out = [];
        for (const q of qs) out.push(await q);
        return out;
    };
    return tag;
}

const queries = [];
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === '@neondatabase/serverless') return { neon: () => makeSqlStub() };
    return originalLoad.call(this, request, ...rest);
};

const app = require('../web_dashboard/server.js');
let server;
let base;
const token = jwt.sign({ user: 'kiran', provider: 'registered' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

test.before(async () => {
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((r) => server.close(r)));

test('a row with a previous scan reports the delta and the change', async () => {
    const res = await fetch(base + '/api/scan-history', { headers: { Authorization: 'Bearer ' + token } });
    const body = await res.json();

    assert.strictEqual(res.status, 200);
    const [latest, first] = body.history;

    assert.strictEqual(latest.scoreDelta, 11, '72 against a previous 61');
    assert.strictEqual(latest.change.fixed, 1, 'CSP was fixed');
    assert.deepStrictEqual(latest.change.fixedNames, ['CSP missing']);
    assert.strictEqual(latest.change.added, 0);
    assert.strictEqual(latest.duration, 4100);

    assert.strictEqual(first.scoreDelta, null, 'a first scan has nothing to compare to');
    assert.strictEqual(first.change, null, 'and reports no change rather than an all-clear');
});

test('the history endpoint requires a session', async () => {
    const res = await fetch(base + '/api/scan-history');
    assert.strictEqual(res.status, 401);
});
