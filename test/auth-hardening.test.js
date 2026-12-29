/**
 * The properties that make a session a session.
 *
 * These all hold today. They are here because each one is a single line away
 * from being wrong, and a weakening would not show up in any other test: the app
 * would keep working perfectly while accepting tokens it should refuse.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const jwt = require('jsonwebtoken');

const SECRET = 'z'.repeat(40);
process.env.JWT_SECRET = SECRET;
process.env.DATABASE_URL = 'postgresql://u:p@db.example.neon.tech/db';
process.env.GITHUB_CLIENT_ID = 'dummy-client';
process.env.GITHUB_CLIENT_SECRET = 'dummy-secret';

const queries = [];

function makeSqlStub() {
    const tag = (strings, ...values) => {
        const text = strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), '');
        queries.push({ text, values });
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

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === '@neondatabase/serverless') return { neon: () => makeSqlStub() };
    return originalLoad.call(this, request, ...rest);
};

const app = require('../web_dashboard/server.js');
let server;
let base;

test.before(async () => {
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((r) => server.close(r)));

const get = (path, token) => fetch(base + path, {
    headers: token ? { Authorization: 'Bearer ' + token } : {}
});

test('a token signed with a different secret is refused', async () => {
    const forged = jwt.sign({ user: 'kiran' }, 'not-the-secret'.repeat(3), { algorithm: 'HS256' });
    assert.strictEqual((await get('/api/scan-history', forged)).status, 403);
});

test('an unsigned token is refused', async () => {
    // alg: none is the classic bypass. jsonwebtoken will not mint one, so build
    // it by hand: header, payload, empty signature.
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ user: 'kiran' })}.`;
    const res = await get('/api/scan-history', none);
    // 401 rather than 403: an empty signature is treated as no token at all.
    // Either way it must not be accepted.
    assert.ok([401, 403].includes(res.status), `expected a refusal, got ${res.status}`);
    assert.notStrictEqual(res.status, 200);
});

test('a token signed with another algorithm is refused', async () => {
    // The algorithm is pinned to HS256. A token signed with the same secret but
    // a different algorithm must not verify - otherwise the pinning is not doing
    // anything, and a future library default could accept something we never
    // meant to accept.
    const hs512 = jwt.sign({ user: 'kiran' }, SECRET, { algorithm: 'HS512', expiresIn: '1h' });
    const res = await get('/api/scan-history', hs512);
    assert.ok([401, 403].includes(res.status), `expected a refusal, got ${res.status}`);
});

test('an expired token is refused', async () => {
    const old = jwt.sign({ user: 'kiran' }, SECRET, { algorithm: 'HS256', expiresIn: '-1h' });
    assert.strictEqual((await get('/api/scan-history', old)).status, 403);
});

test('a valid signature with no user claim is refused', async () => {
    const empty = jwt.sign({ role: 'admin' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    assert.strictEqual((await get('/api/scan-history', empty)).status, 403);
});

test('the history query is scoped by the token, never by the request', async () => {
    queries.length = 0;
    const token = jwt.sign({ user: 'kiran' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    await get('/api/scan-history?username=someone-else', token);

    const q = queries.find((x) => /FROM scan_logs/i.test(x.text));
    assert.ok(q, 'the history query should run');
    assert.match(q.text, /LOWER\(owner_username\) = LOWER\(\$1\)/, 'it must filter by the owner column');
    assert.strictEqual(q.values[0], 'kiran', 'the value comes from the token, not the query string');
});

test('the OAuth callback refuses a call with no state', async () => {
    const res = await fetch(base + '/api/auth/github/callback?code=abc', { redirect: 'manual' });
    assert.ok([400, 401, 403].includes(res.status), `expected a refusal, got ${res.status}`);
    const body = await res.text();
    assert.ok(!/triscout_token|localStorage\.setItem\('token'/.test(body), 'no session may be issued');
});
