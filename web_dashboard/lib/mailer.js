const nodemailer = require('nodemailer');
const { getEnv } = require('../middleware/auth.js');

const TRANSIENT_SMTP_CODES = new Set(['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET', 'EDNS']);
const SINGLE_EMAIL_REGEX = /^[^\s@,;<>()[\]\\]+@[^\s@,;<>()[\]\\]+\.[^\s@,;<>()[\]\\]{2,}$/;
const CONTROL_CHAR_REGEX = /[\r\n\0]/;
const MAX_EMAIL_BODY_BYTES = 200 * 1024;

function sanitizeHeaderValue(value, maxLen = 200) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function isValidSingleEmail(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 254 || CONTROL_CHAR_REGEX.test(trimmed)) return false;
    return SINGLE_EMAIL_REGEX.test(trimmed);
}

function normalizeSmtpConfig(envGetter = getEnv) {
    const host = sanitizeHeaderValue(envGetter('SMTP_HOST') || '', 253);
    const user = sanitizeHeaderValue(envGetter('SMTP_USER') || '', 254);
    const rawPass = envGetter('SMTP_PASS') || '';
    const pass = typeof rawPass === 'string' ? rawPass.trim() : '';
    const from = sanitizeHeaderValue(envGetter('SMTP_FROM') || user, 254);
    const customPort = Number(envGetter('SMTP_PORT'));

    const hasValidPort = Number.isInteger(customPort) && customPort > 0 && customPort <= 65535;
    const hasValidHost = Boolean(host) && !/\s/.test(host);

    // Brevo accepts 587 (STARTTLS), 465 (implicit TLS) and 2525, the last for
    // networks that block the other two - which is what a serverless platform
    // can look like. Keep all of them available even when SMTP_PORT is set,
    // because a blocked port is not a configuration error the operator can see.
    const primaryPort = hasValidPort ? customPort : 587;
    const alternatives = [587, 465, 2525].filter((p) => p !== primaryPort);

    // Brevo's HTTP API goes over 443, which a serverless platform never blocks.
    // When a key is present it is the preferred path, and SMTP becomes the
    // fallback rather than the other way round.
    const apiKey = sanitizeHeaderValue(envGetter('BREVO_API_KEY') || '', 200);
    const smtpConfigured = Boolean(hasValidHost && user && pass && isValidSingleEmail(from));
    const apiConfigured = Boolean(apiKey && isValidSingleEmail(from));

    return {
        configured: smtpConfigured || apiConfigured,
        apiKey,
        smtpConfigured,
        apiConfigured,
        host,
        user,
        pass,
        from,
        primaryPort,
        fallbackPort: alternatives[0] || null,
        ports: [primaryPort, ...alternatives]
    };
}

function classifySmtpError(err) {
    const code = String((err && err.code) || '').toUpperCase();
    const responseCode = Number((err && err.responseCode) || 0);
    const msg = String((err && err.message) || '');

    if (code === 'MISSING_CREDENTIALS' || code === 'ENOAUTH') {
        return {
            category: 'MISSING_CREDENTIALS',
            code: code || 'ENOAUTH',
            retryable: false,
            userMessage: 'Email delivery service is temporarily unavailable. Please try again later.'
        };
    }

    if (
        code === 'EAUTH' ||
        responseCode === 535 ||
        responseCode === 534 ||
        /Username and Password not accepted|Invalid login|Authentication failed/i.test(msg)
    ) {
        return {
            category: 'AUTH_FAILED',
            code: 'EAUTH',
            retryable: false,
            userMessage: 'Email delivery service is temporarily unavailable. Please try again later.'
        };
    }

    if (TRANSIENT_SMTP_CODES.has(code)) {
        return {
            category: 'NETWORK_ERROR',
            code,
            retryable: true,
            userMessage: 'Email delivery timed out. Please retry in a moment.'
        };
    }

    if (responseCode >= 550 && responseCode < 560) {
        return {
            category: 'RECIPIENT_REJECTED',
            code: String(responseCode),
            retryable: false,
            userMessage: 'Recipient email address could not accept messages.'
        };
    }

    return {
        category: 'SMTP_ERROR',
        code: code || 'UNKNOWN',
        retryable: false,
        userMessage: 'Failed to deliver email. Please try again shortly.'
    };
}

function createSmtpTransport(cfg, port, factory = nodemailer.createTransport) {
    const isImplicitTls = port === 465;
    return factory({
        host: cfg.host,
        port,
        secure: isImplicitTls,
        requireTLS: !isImplicitTls,
        tls: {
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true
        },
        connectionTimeout: 7000,
        greetingTimeout: 7000,
        socketTimeout: 10000,
        auth: {
            user: cfg.user,
            pass: cfg.pass
        }
    });
}

function isMailerConfigured(envGetter = getEnv) {
    return normalizeSmtpConfig(envGetter).configured;
}

// Brevo over HTTPS. One POST, no handshake to fail, no port to be blocked.
async function sendViaBrevoApi({ to, subject, text, html, from, apiKey }, fetchImpl = fetch) {
    const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
            'api-key': apiKey,
            'content-type': 'application/json',
            accept: 'application/json'
        },
        body: JSON.stringify({
            sender: { name: 'TriScout TAC-OPS', email: from },
            to: [{ email: to }],
            subject,
            htmlContent: html || undefined,
            textContent: text || undefined,
            headers: {
                'Auto-Submitted': 'auto-generated',
                'X-Auto-Response-Suppress': 'All'
            }
        })
    });

    const bodyText = await res.text();
    if (!res.ok) {
        const err = new Error(`Brevo API rejected the message: ${res.status}`);
        err.category = res.status === 401 || res.status === 403 ? 'MISSING_CREDENTIALS' : 'SMTP_ERROR';
        err.code = res.status === 401 || res.status === 403 ? 'EAUTH' : 'BREVO_API_' + res.status;
        err.responseCode = res.status;
        err.retryable = res.status >= 500 || res.status === 429;
        err.userMessage = 'Email delivery service is temporarily unavailable. Please try again later.';
        err.apiBody = String(bodyText).slice(0, 200);
        throw err;
    }

    let messageId = null;
    try { messageId = JSON.parse(bodyText).messageId || null; } catch (e) { /* body may be empty */ }
    return { ok: true, messageId, portUsed: 443, via: 'brevo-api' };
}

async function sendTriScoutEmail({ to, subject, text, html }, deps = {}) {
    const envGetter = deps.envGetter || getEnv;
    const transportFactory = deps.transportFactory || nodemailer.createTransport;
    const logger = deps.logger || ((level, event, meta) => {
        console.log(JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...meta }));
    });

    const cfg = normalizeSmtpConfig(envGetter);
    if (!cfg.configured) {
        const info = classifySmtpError({ code: 'MISSING_CREDENTIALS' });
        const err = new Error(info.userMessage);
        Object.assign(err, info);
        logger('ERROR', 'SMTP_CONFIG_MISSING', {
            hasHost: Boolean(cfg.host),
            hasUser: Boolean(cfg.user),
            hasPass: Boolean(cfg.pass),
            hasValidFrom: isValidSingleEmail(cfg.from)
        });
        throw err;
    }

    if (!isValidSingleEmail(to)) {
        const err = new Error('Invalid recipient email address.');
        err.category = 'INVALID_PAYLOAD';
        err.code = 'INVALID_RECIPIENT';
        err.retryable = false;
        err.userMessage = err.message;
        throw err;
    }

    const safeTo = to.trim();
    const safeSubject = sanitizeHeaderValue(subject, 200);
    const safeText = typeof text === 'string' ? text : '';
    const safeHtml = typeof html === 'string' ? html : '';

    if (!safeSubject || (!safeText && !safeHtml)) {
        const err = new Error('Email subject and body are required.');
        err.category = 'INVALID_PAYLOAD';
        err.code = 'INVALID_PAYLOAD';
        err.retryable = false;
        err.userMessage = err.message;
        throw err;
    }

    if (Buffer.byteLength(safeText, 'utf8') + Buffer.byteLength(safeHtml, 'utf8') > MAX_EMAIL_BODY_BYTES) {
        const err = new Error('Email payload exceeds maximum allowed size.');
        err.category = 'INVALID_PAYLOAD';
        err.code = 'PAYLOAD_TOO_LARGE';
        err.retryable = false;
        err.userMessage = err.message;
        throw err;
    }

    // HTTPS first: it cannot be blocked by an outbound port policy, which is the
    // failure that took sign-in down. SMTP stays as the fallback.
    if (cfg.apiConfigured) {
        const fetchImpl = deps.fetchImpl || fetch;
        try {
            return await sendViaBrevoApi({ to: safeTo, subject: safeSubject, text: safeText, html: safeHtml, from: cfg.from, apiKey: cfg.apiKey }, fetchImpl);
        } catch (apiErr) {
            logger('ERROR', 'BREVO_API_SEND_FAILED', {
                code: apiErr.code || 'UNKNOWN',
                status: apiErr.responseCode || null,
                retryable: Boolean(apiErr.retryable)
            });
            if (!cfg.smtpConfigured) throw apiErr;
            // fall through to SMTP
        }
    }

    const portsToTry = Array.isArray(cfg.ports) && cfg.ports.length
        ? cfg.ports
        : [cfg.primaryPort];
    let lastError = null;

    for (let i = 0; i < portsToTry.length; i++) {
        const port = portsToTry[i];
        const transport = createSmtpTransport(cfg, port, transportFactory);
        try {
            const info = await transport.sendMail({
                from: `"TriScout TAC-OPS" <${cfg.from}>`,
                replyTo: cfg.from,
                to: safeTo,
                subject: safeSubject,
                text: safeText || undefined,
                ...(safeHtml ? { html: safeHtml } : {}),
                // Transactional headers: they stop auto-responders replying to
                // an address nobody reads, and they tell filters this is a
                // one-to-one message rather than a campaign. One headers object,
                // not two - a duplicate key silently drops the first one.
                headers: {
                    'Auto-Submitted': 'auto-generated',
                    'X-Auto-Response-Suppress': 'All',
                    'X-Entity-Ref-ID': `triscout-${Date.now()}`
                }
            });
            if (typeof transport.close === 'function') transport.close();
            return {
                ok: true,
                messageId: info && info.messageId ? info.messageId : null,
                portUsed: port
            };
        } catch (rawErr) {
            if (typeof transport.close === 'function') transport.close();
            const classified = classifySmtpError(rawErr);
            // Log only safe operational telemetry (never credentials, recipient, subject, or OTP body)
            logger('ERROR', 'SMTP_SEND_ATTEMPT_FAILED', {
                host: cfg.host,
                port,
                code: classified.code,
                category: classified.category,
                responseCode: rawErr && rawErr.responseCode ? rawErr.responseCode : null,
                command: rawErr && rawErr.command ? rawErr.command : null
            });

            lastError = Object.assign(new Error(classified.userMessage), classified);

            // A connection-level failure arrives as UNKNOWN with no server
            // response and no SMTP command: we never got a conversation, so the
            // credentials were never even tested. That is exactly the case a
            // different port fixes, so it has to count as retryable.
            const isConnectionLevel = classified.code === 'UNKNOWN'
                && !(rawErr && rawErr.responseCode)
                && !(rawErr && rawErr.command);
            const shouldRetryNextPort = i < portsToTry.length - 1
                && (TRANSIENT_SMTP_CODES.has(classified.code) || isConnectionLevel);
            if (!shouldRetryNextPort) break;
        }
    }

    throw lastError;
}

module.exports = {
    normalizeSmtpConfig,
    classifySmtpError,
    isMailerConfigured,
    sendTriScoutEmail
};
            
