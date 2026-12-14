/* ============================================================================
   Report email
   ----------------------------------------------------------------------------
   Builds the security assessment email from structured scan data, falling back
   to parsing the plain-text report when no check list is supplied.

   Design notes:
   - table-based layout, because Outlook ignores most modern CSS
   - light background and dark text, so a client that forces its own colours
     cannot invert the card into unreadable dark-on-dark
   - every value escaped; the target and findings come from a scanned site
   ============================================================================ */

const STATUS_ORDER = ['CRITICAL', 'MISSING', 'WARNING', 'NOTICE', 'SECURE'];

const STATUS_STYLE = {
    CRITICAL: { bg: '#fdecec', fg: '#9b1c1c', border: '#f5b5b5', label: 'Critical' },
    MISSING: { bg: '#fff4e5', fg: '#8a4b00', border: '#f0c894', label: 'Missing' },
    WARNING: { bg: '#fff8e1', fg: '#7a5c00', border: '#ecd98a', label: 'Warning' },
    NOTICE: { bg: '#eef4fd', fg: '#1e4b8f', border: '#c3d7f2', label: 'Notice' },
    SECURE: { bg: '#eaf7ef', fg: '#14663a', border: '#b8dfc8', label: 'Pass' }
};

function esc(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function gradeOf(score) {
    if (score >= 90) return { grade: 'A', colour: '#14663a' };
    if (score >= 80) return { grade: 'B', colour: '#1e4b8f' };
    if (score >= 70) return { grade: 'C', colour: '#8a4b00' };
    if (score >= 55) return { grade: 'D', colour: '#a1500a' };
    return { grade: 'E', colour: '#9b1c1c' };
}

// Turns "[i] Page Title: x\n[+] HSTS: ok" into [{tag, text}]
function parseReportLines(reportText) {
    const out = [];
    for (const rawLine of String(reportText || '').split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const m = line.match(/^\[([i+!])\]\s*(.*)$/);
        if (m) {
            out.push({ tag: m[1], text: m[2] });
        } else {
            // headers and score lines keep their own shape
            out.push({ tag: null, text: line });
        }
    }
    return out;
}

function findingsFromChecks(checks) {
    return (checks || [])
        .filter((c) => c && c.name)
        .map((c) => ({
            status: String(c.status || 'NOTICE').toUpperCase(),
            name: String(c.name),
            detail: String(c.detail || ''),
            fix: c.fix ? String(c.fix) : ''
        }))
        .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}

function findingsFromText(reportText) {
    const rows = [];
    for (const { tag, text } of parseReportLines(reportText)) {
        if (tag === '!' || tag === '+') {
            const idx = text.indexOf(':');
            rows.push({
                status: tag === '!' ? 'WARNING' : 'SECURE',
                name: idx > -1 ? text.slice(0, idx).trim() : text,
                detail: idx > -1 ? text.slice(idx + 1).trim() : '',
                fix: ''
            });
        }
    }
    return rows;
}

function pill(status) {
    const s = STATUS_STYLE[status] || STATUS_STYLE.NOTICE;
    return `<span style="display:inline-block;padding:3px 9px;border-radius:11px;font-size:11px;font-weight:700;letter-spacing:.02em;background:${s.bg};color:${s.fg};border:1px solid ${s.border};white-space:nowrap">${esc(s.label)}</span>`;
}

function buildReportEmail({ target, score, grade, checks, reportText, generatedAt, operator }) {
    const numericScore = Number.isFinite(Number(score)) ? Math.round(Number(score)) : null;
    const computed = numericScore == null ? null : gradeOf(numericScore);
    const finalGrade = grade || (computed ? computed.grade : null);
    const gradeColour = computed ? computed.colour : '#1e4b8f';

    const findings = findingsFromChecks(checks);
    const fallbackFindings = findings.length ? [] : findingsFromText(reportText);
    const rows = findings.length ? findings : fallbackFindings;

    const counts = rows.reduce((acc, r) => {
        acc[r.status] = (acc[r.status] || 0) + 1;
        return acc;
    }, {});
    const issues = rows.filter((r) => r.status !== 'SECURE');
    const when = generatedAt ? new Date(generatedAt) : new Date();
    const dateLabel = when.toUTCString().replace('GMT', 'UTC');

    // ---------------------------------------------------------------- plain text
    const textLines = [
        'TRISCOUT — SECURITY ASSESSMENT REPORT',
        '',
        `Target:   ${target}`,
        `Generated: ${dateLabel}`,
        operator ? `Operator: ${operator}` : null,
        numericScore == null ? null : `Score:    ${numericScore}/100${finalGrade ? ` (Grade ${finalGrade})` : ''}`,
        '',
        'SUMMARY',
        `  ${counts.CRITICAL || 0} critical, ${counts.MISSING || 0} missing, ${counts.WARNING || 0} warning, ${counts.NOTICE || 0} notice, ${counts.SECURE || 0} passed`,
        ''
    ].filter((l) => l !== null);

    if (rows.length) {
        textLines.push('FINDINGS');
        for (const r of rows) {
            textLines.push(`  [${(STATUS_STYLE[r.status] || STATUS_STYLE.NOTICE).label.toUpperCase()}] ${r.name}`);
            if (r.detail) textLines.push(`      ${r.detail}`);
            if (r.fix) textLines.push(`      Fix: ${r.fix}`);
        }
        textLines.push('');
    }

    if (!rows.length && reportText) {
        textLines.push('REPORT');
        for (const { tag, text } of parseReportLines(reportText)) {
            textLines.push(`  ${tag ? `[${tag}] ` : ''}${text}`);
        }
        textLines.push('');
    }

    textLines.push(
        '---',
        'Generated by TriScout. Only scan systems you own or have written permission to assess.',
        'https://triscout.quarry.dpdns.org'
    );
    const text = textLines.join('\n');

    // --------------------------------------------------------------------- html
    const summaryCell = (label, value, colour) => `
      <td style="padding:10px 8px;text-align:center;border:1px solid #e6ebf2;border-radius:6px;background:#fbfcfe">
        <div style="font-size:20px;font-weight:700;color:${colour};line-height:1.1">${esc(value)}</div>
        <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.04em;margin-top:2px">${esc(label)}</div>
      </td>`;

    const findingsHtml = rows.length
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:6px">
             <tr>
               <th align="left" style="padding:8px 10px;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:2px solid #e6ebf2;width:96px">Status</th>
               <th align="left" style="padding:8px 10px;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:2px solid #e6ebf2">Control</th>
               <th align="left" style="padding:8px 10px;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:2px solid #e6ebf2">Detail</th>
             </tr>
             ${rows.map((r) => `
             <tr>
               <td style="padding:10px;border-bottom:1px solid #eef2f7;vertical-align:top">${pill(r.status)}</td>
               <td style="padding:10px;border-bottom:1px solid #eef2f7;vertical-align:top;font-size:13px;color:#0f172a;font-weight:600">${esc(r.name)}</td>
               <td style="padding:10px;border-bottom:1px solid #eef2f7;vertical-align:top;font-size:13px;color:#334155;line-height:1.5">${esc(r.detail)}</td>
             </tr>`).join('')}
           </table>`
        : '<p style="margin:10px 0 0;font-size:13px;color:#334155">No individual findings were included with this report.</p>';

    const fixesHtml = issues.length
        ? `<h2 style="margin:26px 0 8px;font-size:14px;color:#0f172a;letter-spacing:.02em">Recommended fixes</h2>
           <ol style="margin:0;padding-left:20px;font-size:13px;color:#334155;line-height:1.6">
             ${issues.map((r) => `<li style="margin-bottom:6px"><strong style="color:#0f172a">${esc(r.name)}</strong> — ${esc(r.fix || r.detail || 'Review this control.')}</li>`).join('')}
           </ol>`
        : `<p style="margin:22px 0 0;padding:12px 14px;background:#eaf7ef;border:1px solid #b8dfc8;border-radius:6px;font-size:13px;color:#14663a">
             Every control in this scan passed. Keep the checks running after each deploy — headers can be dropped by a hosting or CDN change without any code edit.
           </p>`;

    const rawReportHtml = !rows.length && reportText
        ? `<h2 style="margin:26px 0 8px;font-size:14px;color:#0f172a">Raw report</h2>
           <pre style="margin:0;padding:12px;background:#f8fafc;border:1px solid #e6ebf2;border-radius:6px;font-family:Consolas,Menlo,monospace;font-size:12px;color:#334155;line-height:1.55;white-space:pre-wrap">${esc(reportText)}</pre>`
        : '';

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>TriScout security report</title>
</head>
<body style="margin:0;padding:0;background:#f4f6fa;">
<div style="display:none;font-size:1px;color:#f4f6fa;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">
  Security assessment for ${esc(target)}${numericScore == null ? '' : ` — ${numericScore}/100`}
</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fa;padding:28px 12px">
  <tr><td align="center">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:640px;max-width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">

      <tr><td style="background:#0d2850;padding:18px 24px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="color:#ffffff;font-size:15px;font-weight:700;letter-spacing:.14em">TRISCOUT</td>
          <td align="right" style="color:#9dc4f0;font-size:11px;letter-spacing:.06em">SECURITY ASSESSMENT</td>
        </tr></table>
      </td></tr>

      <tr><td style="padding:26px 24px 0">
        <h1 style="margin:0 0 6px;font-size:21px;line-height:1.3;color:#0f172a;font-weight:700">Security Assessment Report</h1>
        <p style="margin:0;font-size:13px;color:#64748b">Prepared ${esc(dateLabel)}${operator ? ` for ${esc(operator)}` : ''}</p>

        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;border:1px solid #e6ebf2;border-radius:8px;background:#fbfcfe">
          <tr><td style="padding:12px 14px">
            <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin-bottom:3px">Target analysed</div>
            <div style="font-size:14px;color:#0f172a;font-family:Consolas,Menlo,monospace;word-break:break-all">${esc(target)}</div>
          </td></tr>
        </table>
      </td></tr>

      <tr><td style="padding:22px 24px 0">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td width="140" style="vertical-align:middle;padding:14px;border:1px solid #e6ebf2;border-radius:8px;background:#fbfcfe;text-align:center">
            <div style="font-size:34px;font-weight:700;color:${gradeColour};line-height:1">${numericScore == null ? '—' : esc(numericScore)}</div>
            <div style="font-size:11px;color:#64748b;letter-spacing:.05em;margin-top:3px">OUT OF 100${finalGrade ? ` · GRADE ${esc(finalGrade)}` : ''}</div>
          </td>
          <td style="width:12px"></td>
          <td style="vertical-align:middle">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              ${summaryCell('Critical', counts.CRITICAL || 0, '#9b1c1c')}
              <td style="width:8px"></td>
              ${summaryCell('Missing', counts.MISSING || 0, '#8a4b00')}
              <td style="width:8px"></td>
              ${summaryCell('Warning', counts.WARNING || 0, '#7a5c00')}
              <td style="width:8px"></td>
              ${summaryCell('Passed', counts.SECURE || 0, '#14663a')}
            </tr></table>
          </td>
        </tr></table>
      </td></tr>

      <tr><td style="padding:24px 24px 0">
        <h2 style="margin:0 0 4px;font-size:14px;color:#0f172a;letter-spacing:.02em">Findings</h2>
        ${findingsHtml}
        ${rawReportHtml}
        ${fixesHtml}
      </td></tr>

      <tr><td style="padding:24px">
        <div style="border-top:1px solid #e6ebf2;padding-top:14px;font-size:11px;color:#94a3b8;line-height:1.6">
          Generated by TriScout — ethical, passive security reconnaissance.<br />
          Scan only systems you own or have written permission to assess.<br />
          <a href="https://triscout.quarry.dpdns.org" style="color:#1e4b8f;text-decoration:none">triscout.quarry.dpdns.org</a>
        </div>
      </td></tr>

    </table>
  </td></tr>
</table>
</body>
</html>`;

    const host = String(target || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const subject = `TriScout security report — ${host}${numericScore == null ? '' : ` — ${numericScore}/100`}`;

    return { subject, text, html };
}

module.exports = { buildReportEmail, parseReportLines, gradeOf };
