/**
 * SSRF guard tests — no network, no stubbing.
 */
const test = require('node:test');
const assert = require('node:assert');
const { isPrivateIp, assertPublicTarget } = require('../web_dashboard/lib/ssrf.js');

test('private and internal addresses are recognised', () => {
    const blocked = [
        '127.0.0.1', '127.1.2.3', '10.0.0.5', '192.168.1.10', '169.254.169.254',
        '172.16.0.1', '172.31.255.255', '100.64.0.1', '0.0.0.0', '::1', '::',
        'fd00::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1'
    ];
    for (const ip of blocked) assert.strictEqual(isPrivateIp(ip), true, `${ip} should be blocked`);
});

test('public addresses are allowed', () => {
    const allowed = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111'];
    for (const ip of allowed) assert.strictEqual(isPrivateIp(ip), false, `${ip} should be allowed`);
});

test('the target guard refuses loopback and non-HTTP schemes', async () => {
    await assert.rejects(() => assertPublicTarget('http://127.0.0.1/'), /Guardrail|private/i);
    await assert.rejects(() => assertPublicTarget('localhost'), /Guardrail|private|resolve/i);
    await assert.rejects(() => assertPublicTarget('file:///etc/passwd'), /http/i);
    await assert.rejects(() => assertPublicTarget('ftp://example.com'), /http/i);
});
