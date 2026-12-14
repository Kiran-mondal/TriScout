/* ============================================================================
   Bound statements
   ----------------------------------------------------------------------------
   The Neon client is a tagged-template function and rejects a plain array at
   runtime: it checks Array.isArray(strings) && Array.isArray(strings.raw) and
   otherwise throws "This function can now be called only as a tagged-template
   function". That check is synchronous, so getting it wrong breaks every query
   at request time rather than at boot.

   bindStatement() keeps the SQL text a constant with $n placeholders and hands
   the driver a proper template-strings array, so values stay bound and the
   statement can never be assembled from input.
   ============================================================================ */

function bindStatement(sql, text, values) {
    if (typeof sql !== 'function') throw new TypeError('bindStatement(sql, text, values) expects the neon tag');
    if (typeof text !== 'string' || !Array.isArray(values)) {
        throw new TypeError('bindStatement(sql, text, values) expects a string and an array');
    }

    const parts = [];
    const bound = [];
    const seen = new Set();
    const re = /\$(\d+)/g;
    let last = 0;
    let match;

    while ((match = re.exec(text)) !== null) {
        const index = Number(match[1]) - 1;
        if (!Number.isInteger(index) || index < 0 || index >= values.length) {
            throw new Error(`bindStatement: placeholder $${match[1]} has no value`);
        }
        parts.push(text.slice(last, match.index));
        last = match.index + match[0].length;
        bound.push(values[index]);
        seen.add(index);
    }
    parts.push(text.slice(last));

    if (seen.size !== values.length) {
        throw new Error('bindStatement: every value must be referenced by a placeholder');
    }

    // A real template-strings array carries a `raw` side; the driver requires it.
    const strings = parts.slice();
    strings.raw = parts.slice();
    return sql(strings, ...bound);
}

module.exports = { bindStatement };
