/* ============================================================================
   What changed between two scans of the same target.

   A score on its own is a snapshot; a score plus "12 fixed, 1 new" is a reason
   to come back next week. The comparison runs over the summaries stored in
   scan_logs.findings, so it needs nothing beyond what a scan already writes.
   ============================================================================ */

function keyOf(finding) {
    return `${String((finding && finding.name) || '')}|${String((finding && finding.status) || '')}`;
}

function diffScan(previous, current) {
    if (!Array.isArray(previous) || !Array.isArray(current)) {
        // No comparable pair: first scan of a target, or a row written before
        // findings were stored. Report nothing rather than a false "all fixed".
        return null;
    }

    const before = new Map(previous.map((f) => [keyOf(f), f]));
    const after = new Map(current.map((f) => [keyOf(f), f]));

    const fixed = [];
    for (const [key, finding] of before) {
        if (!after.has(key)) fixed.push(finding);
    }

    const added = [];
    for (const [key, finding] of after) {
        if (!before.has(key)) added.push(finding);
    }

    return {
        fixed: fixed.length,
        added: added.length,
        fixedNames: fixed.slice(0, 10).map((f) => f.name),
        addedNames: added.slice(0, 10).map((f) => f.name)
    };
}

module.exports = { diffScan };
