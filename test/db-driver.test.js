/**
 * Bound statements, exercised through the REAL Neon driver.
 *
 * The other SQL test stubs the neon module, which is why it never noticed that
 * bindStatement() handed the driver a plain array. The driver checks
 * Array.isArray(strings.raw) and throws synchronously otherwise, so in
 * production every login answered 500 "Authentication service unavailable."
 * with "This function can now be called only as a tagged-template function".
 *
 * No network is needed: the check happens before any request is made.
 */
const test = require('node:test');
const assert = require('node:assert');
const { neon } = require('@neondatabase/serverless');
const { bindStatement } = require('../web_dashboard/lib/sql.js');

const sql = neon('postgresql://user:pass@db.example.neon.tech/neondb');

test('the real driver accepts a statement built by bindStatement', () => {
    const query = bindStatement(sql, 'SELECT a FROM t WHERE x = $1 AND y = $2 LIMIT 1', ['one', 'two']);
    assert.ok(query, 'bindStatement should return the driver query');
    assert.deepStrictEqual(query.queryData.values, ['one', 'two'], 'values should be bound in order');
    // compare the joined form: the driver may pad the parts array
    assert.strictEqual(query.queryData.strings.join('\u00a7'),
        'SELECT a FROM t WHERE x = \u00a7 AND y = \u00a7 LIMIT 1');
});

test('a plain array is rejected by the driver, which is the trap that broke login', () => {
    const parts = ['SELECT 1 WHERE a = ', ' LIMIT 1'];
    assert.throws(() => sql(parts, 'x'), /tagged-template/i);
});

test('the login statement keeps its placeholders and binds the username twice', () => {
    const text = 'SELECT username FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2) LIMIT 1';
    const payload = "probe' OR '1'='1";
    const query = bindStatement(sql, text, [payload, payload]);

    const sent = query.queryData.strings.join('?');
    assert.ok(!sent.includes(payload), 'the payload must not appear in the statement text');
    assert.deepStrictEqual(query.queryData.values, [payload, payload]);
});

test('placeholder and value counts must agree', () => {
    assert.throws(() => bindStatement(sql, 'SELECT $1, $2', ['only-one']), /placeholder \$2 has no value/);
    assert.throws(() => bindStatement(sql, 'SELECT $1', ['a', 'b']), /every value must be referenced/);
});
