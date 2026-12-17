/**
 * The SMTP port fallback.
 *
 * Production showed SMTP_SEND_ATTEMPT_FAILED with code UNKNOWN, no response
 * code and no command: the connection never reached a conversation, so the
 * credentials were never tested. The retry gate only covered a short list of
 * transport codes, so 587 failed once and the send gave up - every sign-in
 * returned 502.
 */
const test = require('node:test');
const assert = require('node:assert');
const { sendTriScoutEmail } = require('../web_dashboard/lib/mailer.js');

const env = {
    SMTP_HOST: 'smtp-relay.brevo.com',
    SMTP_USER: 'user@example.com',
    SMTP_PASS: 'secret',
    SMTP_FROM: 'no-reply@example.com'
};
const envGetter = (k) => env[k];

function connectionFailure() {
    const err = new Error('Connection failed');
    err.code = 'UNKNOWN';          // what nodemailer reports for a blocked port
    err.responseCode = undefined;
    err.command = undefined;
    return err;
}

test('a connection-level failure moves on to the next port', async () => {
    const tried = [];
    const transportFactory = ({ port }) => {
        tried.push(port);
        return {
            sendMail: async () => {
                if (port !== 465) throw connectionFailure();
                return { messageId: '<ok@example.com>' };
            },
            close: () => {}
        };
    };

    const result = await sendTriScoutEmail(
        { to: 'someone@example.com', subject: 'Your TriScout sign-in code', text: 'code 123456' },
        { envGetter, transportFactory, logger: () => {} }
    );

    assert.strictEqual(result.ok, true, 'the send should succeed on the fallback port');
    assert.strictEqual(result.portUsed, 465);
    assert.deepStrictEqual(tried, [587, 465], 'both ports should be attempted in order');
});

test('an authentication failure does not retry, because the port is not the problem', async () => {
    const tried = [];
    const transportFactory = ({ port }) => {
        tried.push(port);
        return {
            sendMail: async () => {
                const err = new Error('Invalid login');
                err.code = 'EAUTH';
                err.responseCode = 535;
                throw err;
            },
            close: () => {}
        };
    };

    await assert.rejects(() => sendTriScoutEmail(
        { to: 'someone@example.com', subject: 'Your TriScout sign-in code', text: 'code 123456' },
        { envGetter, transportFactory, logger: () => {} }
    ));
    assert.deepStrictEqual(tried, [587], 'bad credentials should fail fast, not hammer three ports');
});
