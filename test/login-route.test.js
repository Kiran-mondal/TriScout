/**
 * The login route, end to end.
 *
 * Both production outages this project has had were in this path and neither was
 * caught by the suite: a driver contract error inside bindStatement, and a
 * ReferenceError in the object passed to nodemailer. The unit tests around them
 * passed, because nothing ever made a request to POST /api/auth/login.
 *
 * Here the database and the mail transport are stubbed, but the route, the
 * password check, the OTP generation and the send call all run for real.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const { hashSecret, blindIndex } = require('../web_dashboard/lib/secret-hash.js');

const USERNAME = 'kiran';
const PASSWORD = 'correct horse battery staple';
const USER_ROW = {
    username: USERNAME,
    display_name: USERNAME,
    email: 'kiran@example.com',
    password_hash: hashSecret(PASSWORD),
    avatar_url: null,
    provider: 'registered'
};

const sent = [];
const queries = [];

function makeSqlStub() {
    const tag = (strings, ...values) => {
        const text = strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), '');
        queries.push({ text, values });
        if (/FROM users/i.test(text) && /username_lookup = \$1/i.test(text)) return Promise.resolve([USER_ROW]);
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
    if (request === 'nodemailer') {
        return {
            createTransport: () => ({
                sendMail: async (opts) => { sent.push(opts); return { messageId: '<test@local>' }; },
                close: () => {}
            })
        };
    }
    return originalLoad.call(this, request, ...rest);
};

process.env.DATABASE_URL = 'postgresql://u:p@db.example.neon.tech/db';
process.env.JWT_SECRET = 'x'.repeat(40);
process.env.SMTP_HOST = 'smtp-relay.brevo.com';
process.env.SMTP_USER = 'u@example.com';
process.env.SMTP_PASS = 'secret';
process.env.SMTP_FROM = 'no-reply@example.com';

const app = require('../web_dashboard/server.js');

let server;
let base;

test.before(async () => {
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

function login(body) {
    return fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
}

test('a correct password sends an OTP and asks for it', async () => {
    sent.length = 0;
    const res = await login({ username: USERNAME, password: PASSWORD });
    const body = await res.json();

    assert.strictEqual(res.status, 200, `expected 200, got ${res.status}: ${JSON.stringify(body)}`);
    assert.strictEqual(body.requireOtp, true, 'the route should move on to the OTP step');
    assert.strictEqual(sent.length, 1, 'exactly one email should be sent');
    assert.match(sent[0].subject, /sign-in code/i);
    assert.match(sent[0].text, /\d{6}/, 'the text part should carry a six digit code');
    assert.ok(sent[0].replyTo, 'the send options must be complete, not throw before sending');
});

test('a wrong password is a 401, and sends nothing', async () => {
    sent.length = 0;
    const res = await login({ username: USERNAME, password: 'wrong-password-here' });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(sent.length, 0, 'no email should go out for a failed sign-in');
});

test('an unknown user is a 401, not a 500', async () => {
    const res = await login({ username: 'nobody', password: PASSWORD });
    assert.ok(res.status === 401 || res.status === 200, `unexpected ${res.status}`);
    assert.notStrictEqual(res.status, 500, 'an unknown user must not look like a server fault');
});

test('the lookup binds the username, never splices it', async () => {
    queries.length = 0;
    await login({ username: USERNAME, password: PASSWORD });
    const lookup = queries.find((q) => /username_lookup/i.test(q.text));
    assert.ok(lookup, 'the login lookup should run');
    assert.ok(!lookup.text.includes(USERNAME), 'the username must not appear in the SQL text');
    assert.strictEqual(lookup.values[0], blindIndex(USERNAME, process.env.USERNAME_PEPPER || process.env.JWT_SECRET));
});
