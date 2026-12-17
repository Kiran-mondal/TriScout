/**
 * Brevo over HTTPS.
 *
 * Sign-in was down because outbound SMTP never connected - UNKNOWN, no response
 * code, no command. HTTPS on 443 is not subject to that port policy, so when an
 * API key is configured it is the transport that gets used.
 */
const test = require('node:test');
const assert = require('node:assert');
const { sendTriScoutEmail, isMailerConfigured } = require('../web_dashboard/lib/mailer.js');

const base = { SMTP_FROM: 'no-reply@example.com' };
const smtp = { ...base, SMTP_HOST: 'smtp-relay.brevo.com', SMTP_USER: 'u@example.com', SMTP_PASS: 'p' };
const api = { ...base, BREVO_API_KEY: 'xkeysib-test' };

const msg = { to: 'someone@example.com', subject: 'Your TriScout sign-in code', text: 'code 123456' };

test('with an API key the message goes over HTTPS, not SMTP', async () => {
    let smtpCreated = false;
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers });
        return { ok: true, status: 201, text: async () => '{"messageId":"<abc@brevo>"}' };
    };

    const result = await sendTriScoutEmail(msg, {
        envGetter: (k) => api[k],
        fetchImpl,
        transportFactory: () => { smtpCreated = true; throw new Error('SMTP should not be used'); },
        logger: () => {}
    });

    assert.strictEqual(result.via, 'brevo-api');
    assert.strictEqual(smtpCreated, false, 'no SMTP transport should be created');
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0].url, /api\.brevo\.com\/v3\/smtp\/email/);
    assert.strictEqual(calls[0].headers['api-key'], 'xkeysib-test');
    assert.deepStrictEqual(calls[0].body.to, [{ email: 'someone@example.com' }]);
    assert.strictEqual(calls[0].body.subject, 'Your TriScout sign-in code');
    assert.strictEqual(calls[0].body.sender.email, 'no-reply@example.com');
});

test('a failed API call falls back to SMTP when SMTP is configured', async () => {
    const env = { ...api, ...smtp };
    const fetchImpl = async () => ({ ok: false, status: 500, text: async () => 'upstream error' });
    const ports = [];

    const result = await sendTriScoutEmail(msg, {
        envGetter: (k) => env[k],
        fetchImpl,
        transportFactory: ({ port }) => {
            ports.push(port);
            return { sendMail: async () => ({ messageId: '<smtp@x>' }), close: () => {} };
        },
        logger: () => {}
    });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(ports[0], 587, 'SMTP is the fallback, so it starts at 587');
});

test('an API key alone is a configured mailer', () => {
    assert.strictEqual(isMailerConfigured((k) => api[k]), true);
    assert.strictEqual(isMailerConfigured((k) => ({ ...base, SMTP_HOST: 'x', SMTP_USER: 'y', SMTP_PASS: 'z' })[k]), true);
    assert.strictEqual(isMailerConfigured((k) => base[k]), false, 'a From address alone is not enough');
});
