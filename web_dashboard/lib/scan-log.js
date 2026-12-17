/* ============================================================================
   What a scan log is allowed to keep.

   A finding is worth storing. The material that produced it is not: if a scan
   discovers an exposed .env, the secret inside it belongs to the person being
   scanned, and keeping it here would make this database a copy of it. The
   summary keeps the verdict and drops the evidence - enough to show what was
   found and when, not enough to leak it.
   ============================================================================ */

function summariseFindings(checks) {
    if (!Array.isArray(checks)) return null;
    return checks.slice(0, 100).map((c) => ({
        name: String((c && c.name) || '').slice(0, 120),
        status: String((c && c.status) || '').slice(0, 16),
        category: String((c && c.category) || '').slice(0, 40)
    }));
}

module.exports = { summariseFindings };
