/**
 * What a scan log is allowed to keep.
 *
 * The finding is worth storing. The material that produced it is not - an
 * exposed .env contains someone else's secret, and a scan log must not become a
 * copy of it.
 */
const test = require('node:test');
const assert = require('node:assert');
const { summariseFindings } = require('../web_dashboard/lib/scan-log.js');

test('keeps the verdict and drops the evidence', () => {
    const summary = summariseFindings([{
        name: 'Exposed .env',
        status: 'CRITICAL',
        category: 'Exposure',
        detail: 'SECRET_KEY=sk_live_abc123',
        fix: 'Delete the file.',
        whoCanFix: 'your code',
        platformHint: 'nginx'
    }]);

    assert.deepStrictEqual(summary, [{ name: 'Exposed .env', status: 'CRITICAL', category: 'Exposure' }]);
    assert.ok(!JSON.stringify(summary).includes('sk_live'), 'the secret must not survive summarising');
    assert.ok(!JSON.stringify(summary).includes('Delete the file'), 'fix text is not log material either');
});

test('is bounded, so a hostile page cannot inflate a row', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ name: 'x'.repeat(400), status: 'NOTICE', category: 'c' }));
    const summary = summariseFindings(many);
    assert.strictEqual(summary.length, 100, 'at most 100 findings');
    assert.strictEqual(summary[0].name.length, 120, 'names are truncated');
});

test('no checks means no findings, not an empty object', () => {
    assert.strictEqual(summariseFindings(null), null);
    assert.strictEqual(summariseFindings(undefined), null);
    assert.deepStrictEqual(summariseFindings([]), []);
});
