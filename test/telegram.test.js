/**
 * Telegram in-app browser / Mini App checks.
 * Static only — no network, no browser — so they run in CI.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('both pages load the Telegram integration', () => {
    for (const page of ['public/index.html', 'web_dashboard/views/index.html']) {
        const html = read(page);
        assert.match(html, /<script[^>]+src="\/js\/telegram\.js/, `${page} does not load /js/telegram.js`);
        assert.match(html, /<script[^>]+src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"/,
            `${page} does not load the Telegram SDK`);
    }
});

test('both pages declare viewport-fit=cover for the notch', () => {
    for (const page of ['public/index.html', 'web_dashboard/views/index.html']) {
        assert.match(read(page), /viewport-fit=cover/, `${page} is missing viewport-fit=cover`);
    }
});

test('Telegram init happens once, in telegram.js', () => {
    const module = read('public/js/telegram.js');
    assert.match(module, /tg\.ready\(\)/, 'ready() should be called');
    assert.match(module, /tg\.expand\(\)/, 'expand() should be called');
    // ready() must come before expand(), or iOS ignores the expand
    assert.ok(module.indexOf('tg.ready()') < module.indexOf('tg.expand()'),
        'ready() must be called before expand()');

    for (const page of ['public/js/dashboard.js', 'public/js/login.js']) {
        const js = read(page);
        assert.ok(!/Telegram\.WebApp\.expand\(\)/.test(js),
            `${page} still initialises Telegram itself`);
    }
});

test('external links are routed through openLink', () => {
    const module = read('public/js/telegram.js');
    assert.match(module, /tg\.openLink\(/, 'external links must use openLink()');
    assert.match(module, /isExternal/, 'external links must be detected');
});

test('GitHub sign-in is marked external so it leaves the Telegram frame', () => {
    const html = read('public/index.html');
    const anchor = (html.match(/<a\b[^>]*href="\/api\/auth\/github"[^>]*>/g) || [])[0];
    assert.ok(anchor, 'the GitHub sign-in link is missing');
    assert.match(anchor, /data-external="true"/,
        'the GitHub link must be marked data-external so openLink handles it');
});
