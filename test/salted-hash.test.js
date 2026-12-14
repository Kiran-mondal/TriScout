/**
 * Salted hashing for stored secrets.
 *
 * A salted hash must be non-deterministic (that is the point), which means it
 * cannot be queried. These tests pin both halves: the hash is salted and
 * verifiable, and the blind index is what lookups actually match on.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { hashSecret, verifySecret, blindIndex } = require('../web_dashboard/lib/secret-hash.js');

test('the same secret hashes differently every time (salt)', () => {
    const a = hashSecret('ArghyaKiran');
    const b = hashSecret('ArghyaKiran');
    assert.notStrictEqual(a, b, 'two hashes of the same value must differ');
    assert.match(a, /^[a-f0-9]{32}:[a-f0-9]{128}$/, 'expected salt:derived hex');
});

test('a hash verifies only against its own secret', async () => {
    const stored = hashSecret('correct horse battery staple');
    assert.strictEqual(await verifySecret('correct horse battery staple', stored), true);
    assert.strictEqual(await verifySecret('correct horse battery stapl', stored), false);
    assert.strictEqual(await verifySecret('', stored), false);
});

test('malformed stored values are rejected without throwing', async () => {
    for (const bad of [null, undefined, '', 'no-colon', 'salt:', ':deadbeef']) {
        assert.strictEqual(await verifySecret('x', bad), false, `should reject ${JSON.stringify(bad)}`);
    }
});

test('the blind index is deterministic and normalised', () => {
    const p = 'server-pepper-value';
    assert.strictEqual(blindIndex('ArghyaKiran', p), blindIndex('  arghyakiran  ', p));
    assert.notStrictEqual(blindIndex('ArghyaKiran', p), blindIndex('ArghyaKiran', 'other-pepper'));
    assert.match(blindIndex('ArghyaKiran', p), /^[a-f0-9]{64}$/);
});

test('the blind index needs a pepper', () => {
    assert.throws(() => blindIndex('someone', ''), /pepper/);
});

test('the server looks users up by the index, never by plaintext username', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'web_dashboard/server.js'), 'utf8');
    assert.match(server, /WHERE username_lookup = \$1 OR LOWER\(email\) = LOWER\(\$2\)/,
        'the login lookup must match username_lookup');
    assert.ok(!/WHERE LOWER\(username\) = LOWER/.test(server),
        'no lookup may compare the plaintext username any more');
    assert.match(server, /INSERT INTO users \([^)]*username_hash[^)]*username_lookup[^)]*display_name/,
        'registration must store the salted hash, the index and the display name');
});
