/**
 * GitHub sign-in regression tests.
 *
 * Two things broke the button once already, and both are cheap to guard:
 *   1. the callback page handed the token to an inline <script>, which the CSP
 *      blocks — so the token was never stored and the page sat blank;
 *   2. the sign-in anchor was intercepted by a click handler that called a
 *      function which did not exist, so preventDefault() cancelled the
 *      navigation and the button did nothing.
 *
 * These are static checks, so they run anywhere with no browser and no network.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('the server never emits an inline executable script (CSP forbids them)', () => {
    const server = read('web_dashboard/server.js');
    // (?=[\s>]) skips the /<script\b/gi regex literal that also lives in this file
    const tags = server.match(/<script(?=[\s>])[^>]*>/g) || [];
    const inline = tags.filter((t) => !/\bsrc=/.test(t) && !/application\/ld\+json/.test(t));
    assert.deepStrictEqual(inline, [], `inline scripts found in server.js: ${inline.join(' | ')}`);
});

test('the OAuth callback hands the token to an external script', () => {
    const server = read('web_dashboard/server.js');
    assert.match(server, /<script src="\/js\/oauth-callback\.js" data-token=/,
        'the callback must pass the token on the script tag, not inline');
    assert.ok(fs.existsSync(path.join(ROOT, 'public/js/oauth-callback.js')),
        'public/js/oauth-callback.js is missing');
});

test('the callback script stores the token and redirects', () => {
    const script = read('public/js/oauth-callback.js');
    assert.match(script, /localStorage\.setItem\('token'/, 'it must store the token');
    assert.match(script, /location\.replace\('\/dashboard'\)/, 'it must continue to the dashboard');
});

test('the GitHub sign-in anchor navigates instead of being intercepted', () => {
    const html = read('public/index.html');
    const anchor = (html.match(/<a\b[^>]*href="\/api\/auth\/github"[^>]*>/g) || [])[0];
    assert.ok(anchor, 'the GitHub sign-in link is missing');
    assert.ok(!/data-action=/.test(anchor),
        'the link must not carry a data-action: the delegated handler cancels the navigation');
});

test('nothing calls a GitHub handler that does not exist', () => {
    const login = read('public/js/login.js');
    assert.ok(!/handleGithubOAuth/.test(login),
        'login.js still references handleGithubOAuth, which is not defined anywhere');
    // and if it is referenced anywhere, it must be defined somewhere
    const defined = /function\s+handleGithubOAuth\s*\(/.test(login);
    if (/handleGithubOAuth/.test(login)) assert.ok(defined, 'handleGithubOAuth is called but never defined');
});
