/**
 * SQL injection regression tests.
 *
 * The login path (and every other query in the app) uses the Neon tagged
 * template, which sends values as bound parameters instead of splicing them
 * into the statement. These tests lock that in: they stub the database client,
 * drive the auth endpoints with classic injection payloads, and assert that the
 * payload only ever appears in the parameter array — never in the SQL text.
 *
 * Run with: npm test
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const captured = [];

function makeSqlStub() {
    const tag = (strings, ...values) => {
        const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? '$' + (i + 1) : ''), '');
        captured.push({ text, values });
        return Promise.resolve([]);
    };
    tag.transaction = async (queries) => {
        const out = [];
        for (const q of queries) out.push(await q);
        return out;
    };
    return tag;
}

// Swap the database client before the server module is loaded.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '@neondatabase/serverless') return { neon: () => makeSqlStub() };
    return originalLoad.apply(this, arguments);
};

process.env.DATABASE_URL = 'postgres://stub/stub';
process.env.NODE_ENV = 'test';

const app = require('../web_dashboard/server.js');
const PAYLOADS = [
    "' OR '1'='1",
    "admin'--",
    "'; DROP TABLE users; --",
    "' UNION SELECT username, password_hash FROM users --",
    "\" OR \"\"=\""
];

let server;
let base;

test.before(async () => {
    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

function post(path, body) {
    return fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
}

test('login binds the username as a parameter, never splices it into the SQL', async () => {
    for (const payload of PAYLOADS) {
        captured.length = 0;
        const res = await post('/api/auth/login', { username: payload, password: 'irrelevant-pass' });

        assert.ok(res.status >= 400 && res.status < 500,
            `payload ${JSON.stringify(payload)} should be rejected, got ${res.status}`);

        const loginQuery = captured.find((q) => /username_lookup = \$1/i.test(q.text));
        assert.ok(loginQuery, 'expected the login lookup to be sent');

        assert.ok(!loginQuery.text.includes(payload),
            `SQL text must not contain the payload: ${loginQuery.text}`);
        assert.ok(loginQuery.values.some((v) => String(v) === payload),
            'payload should be bound as a parameter value');

        // No statement may contain the payload, including the OTP and RLS ones.
        for (const q of captured) {
            assert.ok(!q.text.includes(payload), `payload leaked into SQL: ${q.text}`);
        }
    }
});

test('login query uses placeholders rather than literal values', async () => {
    captured.length = 0;
    await post('/api/auth/login', { username: 'operator', password: 'x' });
    const loginQuery = captured.find((q) => /username_lookup = \$1/i.test(q.text));
    assert.ok(loginQuery, 'expected the login lookup');
    assert.match(loginQuery.text, /\$\d+/, 'expected at least one bound parameter');
    assert.ok(!loginQuery.text.includes('operator'), 'the username must not appear in the SQL text');
});

test('the login statement is a constant with $1/$2 placeholders', async () => {
    captured.length = 0;
    await post('/api/auth/login', { username: 'probe_user', password: 'x' });
    const loginQuery = captured.find((q) => /FROM users/i.test(q.text));
    assert.ok(loginQuery, 'expected a users query');

    const text = loginQuery.text.replace(/\s+/g, ' ').trim();
    assert.strictEqual(
        text,
        'SELECT username, display_name, email, password_hash, avatar_url, provider FROM users '
        + 'WHERE username_lookup = $1 OR LOWER(email) = LOWER($2) LIMIT 1',
        'the login statement text must stay a constant with bound placeholders'
    );
    // $1 is the blind index of the username, $2 is the raw input for the email
    // comparison — neither is spliced into the statement text.
    assert.strictEqual(loginQuery.values.length, 2, 'expected two bound values');
    assert.match(loginQuery.values[0], /^[a-f0-9]{64}$/, '$1 should be the blind index');
    assert.strictEqual(loginQuery.values[1], 'probe_user', '$2 should carry the raw input');
});

test('other auth endpoints bind their inputs too', async () => {
    const cases = [
        ['/api/auth/login-verify', { email: PAYLOADS[0], otp: '123456' }],
        ['/api/auth/register-request', { username: 'ab', email: PAYLOADS[3], password: 'short' }],
        ['/api/auth/forgot-password', { identifier: PAYLOADS[1] }]
    ];
    for (const [path, body] of cases) {
        captured.length = 0;
        await post(path, body);
        for (const q of captured) {
            for (const payload of PAYLOADS) {
                assert.ok(!q.text.includes(payload),
                    `${path} leaked ${JSON.stringify(payload)} into SQL: ${q.text}`);
            }
        }
    }
});
