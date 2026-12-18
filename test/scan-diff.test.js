const test = require('node:test');
const assert = require('node:assert');
const { diffScan } = require('../web_dashboard/lib/scan-diff.js');

const f = (name, status) => ({ name, status, category: 'Headers' });

test('counts what was fixed and what appeared', () => {
    const before = [f('CSP missing', 'CRITICAL'), f('HSTS not sent', 'MISSING'), f('Mixed content', 'WARNING')];
    const after = [f('HSTS not sent', 'MISSING'), f('Mixed content', 'WARNING'), f('Open redirect', 'CRITICAL')];

    const diff = diffScan(before, after);
    assert.strictEqual(diff.fixed, 1);
    assert.strictEqual(diff.added, 1);
    assert.deepStrictEqual(diff.fixedNames, ['CSP missing']);
    assert.deepStrictEqual(diff.addedNames, ['Open redirect']);
});

test('a status change counts as one fixed and one added', () => {
    const diff = diffScan([f('CSP missing', 'CRITICAL')], [f('CSP missing', 'MISSING')]);
    assert.strictEqual(diff.fixed, 1);
    assert.strictEqual(diff.added, 1);
});

test('an unchanged scan reports zero on both sides', () => {
    const same = [f('HSTS not sent', 'MISSING')];
    const diff = diffScan(same, same);
    assert.deepStrictEqual([diff.fixed, diff.added], [0, 0]);
});

test('no comparable pair is null, not a false all-clear', () => {
    assert.strictEqual(diffScan(null, [f('x', 'NOTICE')]), null);
    assert.strictEqual(diffScan([f('x', 'NOTICE')], null), null);
    assert.strictEqual(diffScan(undefined, undefined), null);
});
