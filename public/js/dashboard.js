/* ============================================================================
   TriScout v2.4 TAC-OPS Dashboard Controller (Go Recon Engine Integrated)
   ============================================================================ */
let currentScanData = null;
let sessionScanCount = 0;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    }
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), timeoutMs);
    return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(id));
}

function showRuntimeError(msg) {
    const banner = document.getElementById('runtime-error-banner');
    const text = document.getElementById('runtime-error-text');
    if (!banner || !text) return;
    text.textContent = msg;
    banner.classList.remove('hidden');
}

window.addEventListener('error', (event) => {
    showRuntimeError('Runtime UI error caught: ' + (event.message || 'Unknown error'));
});
window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason && event.reason.message ? event.reason.message : 'Network or async operation failed.';
    showRuntimeError('Async error caught: ' + reason);
});

function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
}

function signOutSession() {
    localStorage.removeItem('token');
    sessionStorage.clear();
    window.location.href = '/login';
}

function toggleMobileSidebar() {
    const sb = document.getElementById('mobileSidebar');
    const ov = document.getElementById('sidebarOverlay');
    const btn = document.getElementById('mobileMenuBtn');
    if (sb && ov) {
        const isOpening = sb.classList.contains('-translate-x-full');
        sb.classList.toggle('-translate-x-full');
        ov.classList.toggle('hidden');
        if (btn) btn.setAttribute('aria-expanded', String(isOpening));
    }
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const sb = document.getElementById('mobileSidebar');
        const ov = document.getElementById('sidebarOverlay');
        const btn = document.getElementById('mobileMenuBtn');
        if (sb && !sb.classList.contains('-translate-x-full') && window.innerWidth < 1024) {
            sb.classList.add('-translate-x-full');
            if (ov) ov.classList.add('hidden');
            if (btn) btn.setAttribute('aria-expanded', 'false');
        }
    }
});

function applyTabDomSwitch(tabId) {
    document.querySelectorAll('.tab-view').forEach(sec => {
        sec.classList.add('hidden');
        sec.classList.remove('tab-view-enter');
    });
    const activeSec = document.getElementById('tab-' + tabId);
    if (activeSec) {
        activeSec.classList.remove('hidden');
        if (!document.startViewTransition) {
            void activeSec.offsetWidth;
            activeSec.classList.add('tab-view-enter');
        }
    }

    // Repaint the SVG topology whenever Overview becomes visible again, so the
    // diagram is never left blank after a tab round-trip.
    if (tabId === 'overview' && window.TriScoutTopology && typeof window.TriScoutTopology.refresh === 'function') {
        try {
            window.TriScoutTopology.refresh();
        } catch (e) {
            showRuntimeError('Topology refresh failed: ' + (e.message || 'unknown error'));
        }
    }

    document.querySelectorAll('.sidebar-item').forEach(link => link.classList.remove('sidebar-active'));
    const activeNav = document.querySelector('[data-tab="' + tabId + '"]');
    if (activeNav) activeNav.classList.add('sidebar-active');

    const titles = {
        overview: 'OVERVIEW // COMMAND CENTER',
        scanner: 'TARGET SCANNER // RECONNAISSANCE',
        reports: 'REPORTS & EXPORT // DISPATCH',
        cli: 'CLI TOOL // NPM PACKAGE',
        project: 'MY PROJECTS // PORTFOLIO',
        profile: 'ACCOUNT & SYSTEM // SETTINGS'
    };
    const titleEl = document.getElementById('top-page-title');
    if (titleEl && titles[tabId]) titleEl.textContent = titles[tabId];
}

function switchTab(e, tabId) {
    if (e) e.preventDefault();

    const sb = document.getElementById('mobileSidebar');
    const ov = document.getElementById('sidebarOverlay');
    const btn = document.getElementById('mobileMenuBtn');
    if (sb && !sb.classList.contains('-translate-x-full') && window.innerWidth < 1024) {
        sb.classList.add('-translate-x-full');
        if (ov) ov.classList.add('hidden');
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof document.startViewTransition === 'function' && !reducedMotion) {
        const vt = document.startViewTransition(() => applyTabDomSwitch(tabId));
        vt.finished.finally(() => {
            if (window.TriScoutMascot && typeof window.TriScoutMascot.onTabChange === 'function') {
                window.TriScoutMascot.onTabChange();
            }
        });
    } else {
        applyTabDomSwitch(tabId);
        if (window.TriScoutMascot && typeof window.TriScoutMascot.onTabChange === 'function') {
            window.TriScoutMascot.onTabChange();
        }
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    return false;
}

// ============================================================================
// Terminal Stream & Paced Target Reconnaissance
// ============================================================================
function appendTerm(type, msg) {
    const tb = document.getElementById('terminal-body');
    const ap = document.getElementById('terminal-append-point');
    if (!tb || !ap) return null;

    const div = document.createElement('div');
    div.className = 'term-log-line py-0.5';

    const timeSpan = document.createElement('span');
    timeSpan.className = 'text-[#bae0ff]/65';
    timeSpan.textContent = '[' + new Date().toLocaleTimeString() + '] ';

    const typeSpan = document.createElement('span');
    let color = 'text-[#39ff88]';
    if (type === '[VULN]' || type === '[ERROR]') color = 'text-[#ffb4ab]';
    else if (type === '[RECON]' || type === '[DNS]' || type === '[PORT]') color = 'text-[#7ce0ff]';
    typeSpan.className = 'font-bold ' + color;
    typeSpan.textContent = type + ' ';

    const msgNode = document.createTextNode(String(msg == null ? '' : msg));
    div.append(timeSpan, typeSpan, msgNode);
    tb.insertBefore(div, ap);
    tb.scrollTop = tb.scrollHeight;
    return div;
}

function clearTerminalBuffer() {
    const tb = document.getElementById('terminal-body');
    if (tb) tb.innerHTML = '<div id="terminal-append-point"></div>';
}

async function resolveDNS(domain) {
    try {
        const clean = domain.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
        const res = await fetchWithTimeout('https://dns.google/resolve?name=' + encodeURIComponent(clean) + '&type=A', {}, 6000);
        const data = await res.json();
        if (data && data.Answer && data.Answer.length > 0) {
            return { ip: data.Answer[0].data, host: clean };
        }
    } catch (e) {}
    return { ip: 'Resolved via Backend', host: domain.replace(/^https?:\/\//, '').split('/')[0] };
}

function getRemediationAdvice(name) {
    if (name.includes('HSTS') || name.includes('TLS')) return 'Add "Strict-Transport-Security: max-age=63072000; includeSubDomains; preload" and renew TLS certificates before expiry.';
    if (name.includes('CSP')) return 'Configure a strict "Content-Security-Policy" header to mitigate XSS and unauthorized script execution.';
    if (name.includes('Isolation') || name.includes('X-Frame')) return 'Set "X-Frame-Options: DENY" or COOP/CORP headers to prevent iframe clickjacking.';
    if (name.includes('MIME')) return 'Add "X-Content-Type-Options: nosniff" to prevent browser MIME-type sniffing.';
    if (name.includes('Fingerprint') || name.includes('Tech Stack')) return 'Disable "X-Powered-By" headers and hide generator version meta tags.';
    if (name.includes('Key') || name.includes('Secrets')) return 'Rotate exposed API keys immediately and store secrets in server-side environment variables.';
    if (name.includes('Error')) return 'Disable raw stack traces and SQL error details in production responses.';
    if (name.includes('CORS') || name.includes('Origin')) return 'Restrict Access-Control-Allow-Origin to explicit trusted origins instead of "*".';
    return 'Enforce strict rate limiting and secure session flags at the reverse proxy or API gateway level.';
}

async function executeTargetAssessment(customTarget) {
    const inputEl = document.getElementById('target-domain-input');
    const target = (customTarget || (inputEl ? inputEl.value : '')).trim();
    if (!target) return alert('Please enter a target domain or URL first!');

    const comp = document.getElementById('compliance-check');
    if (comp && !comp.checked) return alert('Please verify the ethical authorization checkbox first.');

    switchTab(null, 'scanner');
    await sleep(160);

    const btn = document.getElementById('dispatch-recon-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-symbols-outlined text-base animate-spin">sync</span><span>Scanning Target...</span>';
    }

    setText('mission-status-badge', 'STATE: ACTIVE PROBING');
    setText('sidebar-active-target', target);
    setText('term-stream-badge', 'PROBING');

    const start = performance.now();

    const line1 = appendTerm('[RECON]', 'Initiating passive security scan for: ' + target);
    if (window.TriScoutMascot && line1) window.TriScoutMascot.inspectTerminalLine(line1);
    await sleep(340);

    const dns = await resolveDNS(target);
    const line2 = appendTerm('[DNS]', 'Host ' + dns.host + ' resolved to IPv4: ' + dns.ip);
    if (window.TriScoutMascot && line2) window.TriScoutMascot.inspectTerminalLine(line2);
    await sleep(340);

    try {
        const line3 = appendTerm('[RECON]', 'Dispatching Go Recon Engine (HTTP headers, TLS cert, DNS/SPF/DMARC, ports & leaks)...');
        if (window.TriScoutMascot && line3) window.TriScoutMascot.inspectTerminalLine(line3);

        const authHeaders = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + localStorage.getItem('token')
        };

        let res = await fetchWithTimeout('/api/scanner', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ target: target })
        }, 15000);

        // Safe fallback to Node.js scanner if Go endpoint is unavailable
        if (res.status === 404 || res.status === 502 || res.status === 503) {
            appendTerm('[INFO]', 'Go engine unavailable, falling back to Node.js scanner...');
            res = await fetchWithTimeout('/api/scan-headers', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({ target: target })
            }, 15000);
        }

        const data = await res.json();
        const latency = Math.round(performance.now() - start);

        if (res.status === 401 || res.status === 403) {
            appendTerm('[ERROR]', data.error || 'Session expired. Please sign in again.');
            if (res.status === 401) signOutSession();
            return;
        }

        if (!data.success) {
            appendTerm('[ERROR]', data.error || 'Target scan failed.');
            return;
        }

        // Display Go-exclusive telemetry
        if (data.engine) {
            appendTerm('[INFO]', 'Engine: ' + data.engine + ' (HTTP ' + (data.httpStatus || 200) + ')');
        }
        if (data.tls && data.tls.enabled) {
            appendTerm('[PASS]', 'TLS: ' + data.tls.version + ' | Issuer: ' + (data.tls.issuer || 'Unknown') + ' | Expires in ' + data.tls.daysLeft + ' day(s)');
        }
        if (data.dns) {
            appendTerm('[DNS]', 'Email Auth: SPF=' + (data.dns.hasSpf ? 'YES' : 'NO') + ', DMARC=' + (data.dns.hasDmarc ? 'YES' : 'NO'));
        }
        if (Array.isArray(data.open_ports) && data.open_ports.length > 0) {
            const portSummary = data.open_ports.map(p => p.port + '/' + p.service).join(', ');
            appendTerm('[PORT]', 'Open Common Ports: ' + portSummary);
        }

        sessionScanCount++;
        const score = typeof data.score === 'number' ? data.score : 50;
        const checks = Array.isArray(data.checks) ? data.checks : [];
        const resolvedIp = (data.dns && Array.isArray(data.dns.ips) && data.dns.ips[0]) || dns.ip;

        currentScanData = {
            target: target,
            host: data.scanned_target || dns.host,
            ip: resolvedIp,
            engine: data.engine || 'triscout-node/2.4',
            score: score,
            checks: checks,
            tls: data.tls || null,
            dns: data.dns || null,
            openPorts: Array.isArray(data.open_ports) ? data.open_ports : [],
            report: data.report,
            latency: latency,
            timestamp: new Date().toLocaleString()
        };

        const reportLines = String(data.report || '').split('\n').filter(l => l.trim());
        for (let i = 0; i < reportLines.length; i++) {
            const line = reportLines[i];
            const tagType = line.startsWith('[+]') ? '[PASS]' : (line.startsWith('[!]') ? '[VULN]' : '[INFO]');
            const lineEl = appendTerm(tagType, line);
            if (window.TriScoutMascot && lineEl) {
                window.TriScoutMascot.inspectTerminalLine(lineEl);
            }
            await sleep(200);
        }

        // === নতুন Python অ্যানালাইসিস শুরু (/api/processor) ===
        try {
            appendTerm('[RECON]', 'Running Python Risk Intelligence & OWASP mapping...');
            const pyRes = await fetchWithTimeout('/api/processor', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({
                    target: currentScanData.target,
                    score: currentScanData.score,
                    checks: currentScanData.checks,
                    tls: currentScanData.tls,
                    dns: currentScanData.dns,
                    open_ports: currentScanData.openPorts
                })
            }, 8000);
            if (pyRes.ok) {
                const pyData = await pyRes.json();
                if (pyData && pyData.success) {
                    currentScanData.analysis = pyData;
                    if (pyData.summaryReport) currentScanData.report += '\n\n' + pyData.summaryReport;
                    if (pyData.grade) {
                        appendTerm('[INFO]', 'Python Risk Grade: ' + pyData.grade + ' (' + pyData.riskLevel + ') | OWASP Findings: ' + (pyData.totalFindings || 0));
                    }
                    (pyData.prioritizedFixes || []).slice(0, 3).forEach(f => {
                        appendTerm('[VULN]', '[' + f.priority + '] ' + f.control + ' (' + f.owasp + ') -> ' + f.action);
                    });
                }
            }
        } catch (pyErr) {}
        // === নতুন Python অ্যানালাইসিস শেষ ===

        // Deep scan: crawl the site and run the safe active probes.
        const deepBox = document.getElementById('deep-scan-check');
        if (deepBox && deepBox.checked) {
            try {
                appendTerm('[RECON]', 'Deep scan: crawling pages and sending read-only probes...');
                const deepRes = await fetchWithTimeout('/api/deep-scan', {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({ target: target, confirm: true })
                }, 45000);
                const deep = await deepRes.json();

                if (deep.success) {
                    appendTerm('[INFO]', deep.summary);
                    if (deep.platform && deep.platform !== 'unknown') {
                        appendTerm('[INFO]', 'Platform detected: ' + deep.platform + '. Fix advice is tailored to it.');
                    }
                    (deep.pages || []).forEach(function (pg) {
                        appendTerm('[RECON]', 'Crawled ' + pg.status + ' ' + pg.url);
                    });
                    (deep.checks || []).forEach(function (c) {
                        if (c.status === 'SECURE') return;
                        appendTerm(c.status === 'CRITICAL' ? '[VULN]' : '[INFO]',
                            '[' + c.status + '] ' + c.name + ': ' + c.detail);
                    });

                    // merge the deeper findings into the scan the dashboard renders
                    currentScanData.checks = deep.checks || currentScanData.checks;
                    currentScanData.score = deep.score;
                    currentScanData.deep = {
                        grade: deep.grade,
                        pages: deep.pages || [],
                        platform: deep.platform
                    };
                    currentScanData.report += '\n\nDEEP SCAN — ' + deep.summary + '\n' +
                        (deep.checks || []).map(function (c) {
                            return '[' + c.status + '] ' + c.name + ': ' + c.detail + '\n    Fix: ' + c.fix;
                        }).join('\n');
                } else {
                    appendTerm('[ERROR]', 'Deep scan: ' + (deep.error || 'failed.'));
                }
            } catch (deepErr) {
                appendTerm('[ERROR]', 'Deep scan could not complete: ' + (deepErr.message || 'network error'));
            }
        }

        localStorage.setItem('triscout_target', target);
        localStorage.setItem('triscout_report', currentScanData.report);
        saveScanHistory(currentScanData);

        if (data.engine && String(data.engine).startsWith('triscout-go')) {
            persistScanHistoryToDb(currentScanData);
        }

        const finalLine = appendTerm('[READY]', 'Scan finished in ' + latency + 'ms. Score: ' + score + '/100.');
        if (window.TriScoutMascot && finalLine) {
            window.TriScoutMascot.inspectTerminalLine(finalLine);
        }
        updateAllDashboardWidgets(currentScanData);
        await sleep(300);

        if (window.TriScoutMascot) {
            await window.TriScoutMascot.sweepTerminalScrollReview();
            if (typeof window.TriScoutMascot.celebrate === 'function') {
                window.TriScoutMascot.celebrate();
            }
        }
    } catch (err) {
        appendTerm('[ERROR]', err.name === 'TimeoutError' ? 'Scan request timed out.' : 'Could not reach scanning API.');
        if (window.TriScoutMascot) window.TriScoutMascot.perchOnRandomBox(true);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-symbols-outlined text-base">rocket_launch</span><span>Initiate Target Scan</span>';
        }
        setText('term-stream-badge', 'READY');
    }
       }
       
function updateAllDashboardWidgets(scan) {
    const checks = scan.checks || [];
    const crit = checks.filter(c => c.status === 'CRITICAL').length;
    const high = checks.filter(c => c.status === 'MISSING' || c.status === 'WARNING').length;
    const med = checks.filter(c => c.status === 'NOTICE').length;
    const low = checks.filter(c => c.status === 'SECURE').length;
    const openIssues = crit + high;

    setText('metric-assets-count', checks.length);
    setText('metric-assets-tag', scan.ip);
    setText('metric-vuln-total', openIssues);
    setText('metric-vuln-tag', openIssues > 0 ? 'Action Req' : 'Secure');
    setText('pill-crit', crit);
    setText('pill-high', high);
    setText('pill-low', low);

    setText('nav-badge-vulns', openIssues > 0 ? (openIssues + ' WARN') : 'CLEAN');
    setText('sidebar-defcon-status', scan.score >= 80 ? 'SECURE' : 'AT RISK');
    setText('mission-status-badge', 'STATE: AUDIT COMPLETE');

    setText('metric-crit-big', String(crit).padStart(2, '0'));
    setText('crit-status-label', crit > 0 ? (crit + ' CRITICAL') : '0 EXPOSED');

    setText('metric-score-big', scan.score + '%');
    const scoreBar = document.getElementById('metric-score-bar');
    if (scoreBar) scoreBar.style.width = scan.score + '%';
    setText('scan-state-badge', 'VERIFIED');
    setText('scans-executed-count', sessionScanCount + ' scan(s) in session');
    setText('scan-latency-text', 'Latency: ' + scan.latency + ' ms');

    setText('hud-ping-badge', 'PING: ' + scan.latency + ' ms');
    setText('topo-banner-tag', '[SYNCED TREE // ' + scan.host.toUpperCase() + ']');
    setText('topo-banner-desc', 'Showing only active controls, assets & exposures actually detected on ' + scan.host + '.');
    setText('topo-scan-clock', 'LATENCY: ' + scan.latency + ' ms');

    const findStatus = (needle) => {
        const match = checks.find(c => c.name && c.name.toLowerCase().includes(needle));
        return match ? match.status : 'CHECKED';
    };
    setText('tele-status-pill', scan.score >= 80 ? 'VERIFIED' : 'AT RISK');
    setText('tele-target-title', 'Target: ' + scan.host);
    setText('tele-suite-pct', checks.length + ' Controls Audited');
    setText('tele-row-error', findStatus('error'));
    setText('tele-row-origin', findStatus('cors'));
    setText('tele-row-tls', findStatus('hsts'));
    setText('tele-row-keys', findStatus('key'));
    setText('tele-row-score', scan.score + ' / 100');

    if (window.TriScoutTopology && typeof window.TriScoutTopology.syncFromScan === 'function') {
        window.TriScoutTopology.syncFromScan(scan);
    }

    setText('lf-all', checks.length);
    setText('lf-crit', crit);
    setText('lf-high', high);
    setText('lf-med', med);
    setText('lf-low', low);

    const container = document.getElementById('ledger-items-container');
    if (container) {
        container.innerHTML = checks.map(c => {
            let borderCls = 'border-[#39ff88]/50 bg-[#0b2f24]/45';
            let badgeCls = 'bg-[#39ff88] text-[#003918]';
            if (c.status === 'CRITICAL') {
                borderCls = 'border-red-400/75 bg-red-950/50';
                badgeCls = 'bg-red-400 text-red-950';
            } else if (c.status === 'MISSING' || c.status === 'WARNING') {
                borderCls = 'border-amber-300/65 bg-amber-950/35';
                badgeCls = 'bg-amber-300 text-black';
            } else if (c.status === 'NOTICE') {
                borderCls = 'border-[#7ce0ff]/55 bg-[#091e3d]/80';
                badgeCls = 'bg-[#7ce0ff] text-[#0d2850]';
            }

            return '<div data-mascot-ledge class="ledger-card p-4 rounded-sm border transition-all cursor-pointer ' + borderCls + '" data-status="' + escapeHtml(c.status) + '" data-action="toggle-remedy">' +
                '<div class="flex items-center justify-between gap-2 mb-1.5">' +
                    '<div class="flex items-center gap-2">' +
                        '<span class="px-2 py-0.5 text-[10px] font-bold uppercase ' + badgeCls + '">' + escapeHtml(c.status) + '</span>' +
                        '<span class="font-bold text-xs sm:text-sm text-white">' + escapeHtml(c.name) + '</span>' +
                    '</div>' +
                    '<span class="text-[11px] text-[#bae0ff]">' + escapeHtml(c.impact) + '</span>' +
                '</div>' +
                '<p class="text-xs text-[#bae0ff] font-sans mb-1">' + escapeHtml(c.detail) + '</p>' +
                '<div class="rem-box hidden mt-2.5 pt-2.5 border-t border-[#bae0ff]/25 text-xs text-[#7ce0ff]">' +
                    '<strong>Fix:</strong> ' + escapeHtml(c.fix || getRemediationAdvice(String(c.name || ''))) +
                    (c.whoCanFix ? '<div class="mt-1.5 text-[11px] text-[#bae0ff]"><strong>Who can fix it:</strong> ' +
                        escapeHtml({ host: 'your host or CDN', code: 'your website code', content: 'your content' }[c.whoCanFix] || c.whoCanFix) + '</div>' : '') +
                    (c.platformHint ? '<div class="mt-1 text-[11px] text-[#bae0ff]/80">' + escapeHtml(c.platformHint) + '</div>' : '') +
                '</div>' +
            '</div>';
        }).join('');
    }

    const preview = document.getElementById('reportPreview');
    if (preview) preview.textContent = 'TARGET: ' + scan.target + '\n\n' + scan.report;
}

function filterLedgerByStatus(status, btn) {
    document.querySelectorAll('.ledger-filter-btn').forEach(b => b.classList.remove('ring-2', 'ring-[#39ff88]'));
    if (btn) btn.classList.add('ring-2', 'ring-[#39ff88]');
    document.querySelectorAll('.ledger-card').forEach(card => {
        const st = card.getAttribute('data-status');
        if (status === 'ALL' || st === status || (status === 'MISSING' && (st === 'MISSING' || st === 'WARNING'))) {
            card.classList.remove('hidden');
        } else {
            card.classList.add('hidden');
        }
    });
}

function saveScanHistory(scan) {
    try {
        const list = JSON.parse(localStorage.getItem('triscout_scan_history') || '[]');
        list.unshift({ target: scan.target, ip: scan.ip, score: scan.score, time: scan.timestamp });
        if (list.length > 10) list.pop();
        localStorage.setItem('triscout_scan_history', JSON.stringify(list));
        renderScanHistory();
    } catch (e) {}
}

function persistScanHistoryToDb(scan) {
    const token = localStorage.getItem('token');
    if (!token || !scan || !scan.target || !scan.report) return;
    fetchWithTimeout('/api/scan-history', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
            target: scan.target,
            score: scan.score,
            report: scan.report,
            // The summary is what makes "what changed" possible next time. Without
            // it every row stores a score and nothing to compare it to.
            checks: Array.isArray(scan.checks) ? scan.checks : undefined,
            durationMs: Number.isFinite(scan.durationMs) ? scan.durationMs : undefined
        })
    }, 8000).catch(() => {});
}

// ---------------------------------------------------------------------------
// Profile photo. The image is read in the browser, checked for type and size,
// then posted as a data URL. The server re-checks the magic bytes and returns a
// fresh token so the new avatar travels with the session.
// ---------------------------------------------------------------------------
const AVATAR_LIMIT_BYTES = 512 * 1024;

function setAvatarStatus(message, isError) {
    const el = document.getElementById('avatar-status');
    if (!el) return;
    el.textContent = message;
    el.className = isError ? 'text-[10px] text-red-300' : 'text-[10px] text-[#9aa4b2]';
}

async function uploadAvatar(file) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        setAvatarStatus('Use a PNG, JPEG or WebP image.', true);
        return;
    }
    if (file.size > AVATAR_LIMIT_BYTES) {
        setAvatarStatus('That image is over 512 KB. Pick a smaller one.', true);
        return;
    }

    // Optimistic: show the photo the moment it is picked, and put the old one
    // back if the server refuses it. Waiting for a 20 second request to see
    // your own picture is the part that feels slow.
    const slots = ['navProfileAvatar', 'profileAvatar']
        .map((id) => document.getElementById(id))
        .filter(Boolean);
    const previous = slots.map((slot) => slot.innerHTML);

    const showAvatar = (src) => {
        for (const slot of slots) {
            const img = document.createElement('img');
            img.src = src;
            img.alt = 'Operator avatar';
            img.className = 'w-full h-full object-cover';
            slot.innerHTML = '';
            slot.appendChild(img);
        }
    };
    const rollBack = () => {
        slots.forEach((slot, i) => { slot.innerHTML = previous[i]; });
    };

    setAvatarStatus('Uploading...', false);

    let dataUrl;
    try {
        dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('Could not read the file.'));
            reader.readAsDataURL(file);
        });
    } catch (err) {
        setAvatarStatus('Could not read that file.', true);
        return;
    }

    showAvatar(dataUrl);

    try {
        const res = await fetchWithTimeout('/api/profile/avatar', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ image: dataUrl })
        }, 20000);
        const data = await res.json();

        if (!data.success) {
            rollBack();
            setAvatarStatus(data.error || 'Upload failed.', true);
            return;
        }

        if (data.token) localStorage.setItem('token', data.token);
        // the server re-encodes the image, so show its version rather than the
        // local preview
        showAvatar(data.avatar);
        setAvatarStatus('Photo updated', false);
    } catch (err) {
        rollBack();
        setAvatarStatus('Upload failed. Check your connection.', true);
    }
}

function renderScanHistory(overrideList) {
    const container = document.getElementById('scan-history-list');
    if (!container) return;
    try {
        const list = Array.isArray(overrideList)
            ? overrideList
            : JSON.parse(localStorage.getItem('triscout_scan_history') || '[]');
        if (!list.length) {
            container.innerHTML = '<div class="p-4 text-center text-[#bae0ff]/80 bg-[#091e3d]/70 border border-[#bae0ff]/25">No scan history recorded in this session yet.</div>';
            return;
        }
        container.innerHTML = list.map(item => {
            // A score is a snapshot; the delta and the change are what make it a
            // trend. Both are null on a first scan, and shown as nothing rather
            // than as a zero that reads like good news.
            const delta = typeof item.scoreDelta === 'number' && item.scoreDelta !== 0
                ? '<span class="text-[10px] font-bold ml-1 ' +
                  (item.scoreDelta > 0 ? 'text-[#39ff88]' : 'text-red-300') + '">' +
                  (item.scoreDelta > 0 ? '\u25b2' : '\u25bc') + Math.abs(item.scoreDelta) + '</span>'
                : '';
            const change = item.change && (item.change.fixed || item.change.added)
                ? '<div class="text-[10px] text-[#9aa4b2] mt-1">' +
                  (item.change.fixed ? item.change.fixed + ' fixed' : '') +
                  (item.change.fixed && item.change.added ? ' \u00b7 ' : '') +
                  (item.change.added ? item.change.added + ' new' : '') + '</div>'
                : '';
            return '<div class="flex items-center justify-between p-3 bg-[#091e3d]/90 border border-[#bae0ff]/35">' +
                '<div><span class="text-[#7ce0ff] font-bold">' + escapeHtml(item.target) + '</span> ' +
                (item.ip ? '<span class="text-[#bae0ff]/75 text-[11px]">(' + escapeHtml(item.ip) + ')</span>' : '') + change + '</div>' +
                '<div class="flex items-center gap-3">' +
                    '<span class="text-[#bae0ff]/75 text-[11px] hidden sm:inline">' + escapeHtml(item.time) + '</span>' +
                    '<span class="px-2 py-0.5 bg-[#113466] border border-[#39ff88]/50 text-[#39ff88] font-bold">Score: ' + escapeHtml(item.score) + '/100' + delta + '</span>' +
                '</div>' +
            '</div>';
        }).join('');
    } catch (e) {}
}

function clearScanHistory() {
    localStorage.removeItem('triscout_scan_history');
    renderScanHistory([]);
}

function exportScanReport(format) {
    if (!currentScanData) return alert('Please run a target scan first before exporting!');
    if (format === 'json') {
        const blob = new Blob([JSON.stringify(currentScanData, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'triscout-report-' + currentScanData.host + '.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } else if (format === 'csv') {
        // Field values come from the scanned site (titles, headers, meta tags), so a
        // cell that begins with = + - @ or a tab/CR is prefixed with a quote: otherwise
        // Excel and Sheets run it as a formula when the report is opened.
        const csvCell = (value) => {
            const raw = String(value == null ? '' : value);
            const guarded = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
            return '"' + guarded.replace(/"/g, '""') + '"';
        };
        const rows = [['Control', 'Category', 'Status', 'Impact', 'Detail'].map(csvCell)];
        currentScanData.checks.forEach(c => rows.push([c.name, c.category, c.status, c.impact, c.detail].map(csvCell)));
        // Leading BOM so Excel reads the file as UTF-8 rather than the local codepage.
        const blob = new Blob(['\ufeff' + rows.map(r => r.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'triscout-findings-' + currentScanData.host + '.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } else if (format === 'pdf') {
        window.print();
    }
}

async function sendReportEmail() {
    const email = document.getElementById('emailInput').value.trim();
    const target = localStorage.getItem('triscout_target');
    const reportData = localStorage.getItem('triscout_report');
    const btn = document.getElementById('reportBtn');

    if (!email) return alert('Please enter a recipient email address!');
    if (!reportData || !target) return alert('No scan report found! Run a scan first.');

    btn.disabled = true;
    btn.textContent = 'Sending...';
    try {
        const res = await fetchWithTimeout('/api/send-report', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + localStorage.getItem('token')
            },
            body: JSON.stringify({
                target: target,
                reportData: reportData,
                emailTo: email,
                score: currentScanData && typeof currentScanData.score === 'number' ? currentScanData.score : undefined,
                checks: currentScanData && Array.isArray(currentScanData.checks)
                    ? currentScanData.checks.map(function (c) {
                        return { name: c.name, status: c.status, detail: c.detail, fix: c.fix };
                    })
                    : undefined
            })
        }, 15000);
        const d = await res.json();
        alert(d.success ? 'SUCCESS: Report sent to ' + email : ('FAILED: ' + d.error));
    } catch (e) {
        alert('Error communicating with email server.');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<span class="material-symbols-outlined text-base">send</span><span>Send Report</span>';
    }
}

function handleTerminalCommand(e) {
    e.preventDefault();
    const inp = document.getElementById('terminal-input');
    const cmd = (inp.value || '').trim();
    if (!cmd) return;
    appendTerm('[USER]', '> ' + cmd);
    inp.value = '';

    const lower = cmd.toLowerCase();
    if (lower === 'help') {
        appendTerm('[INFO]', 'Commands: scan <domain>, status, export json, clear');
    } else if (lower.startsWith('scan ')) {
        const t = cmd.slice(5).trim();
        const domInp = document.getElementById('target-domain-input');
        if (domInp) domInp.value = t;
        executeTargetAssessment(t);
    } else if (lower === 'status') {
        appendTerm('[INFO]', currentScanData ? ('Active Target: ' + currentScanData.host + ' | Engine: ' + currentScanData.engine + ' | Score: ' + currentScanData.score + '/100') : 'Idle. No target scanned yet.');
    } else if (lower === 'export json') {
        exportScanReport('json');
    } else if (lower === 'clear') {
        clearTerminalBuffer();
    } else {
        appendTerm('[INFO]', 'Unknown command. Type "help".');
    }
}

function pasteTargetClipboard() {
    navigator.clipboard.readText().then(t => {
        const inp = document.getElementById('target-domain-input');
        if (inp && t) inp.value = t.trim();
    }).catch(() => {});
}

async function deleteUserAccount() {
    if (!confirm('WARNING: Permanently delete your account and all associated scan logs from Neon PostgreSQL?')) return;
    try {
        const res = await fetchWithTimeout('/api/account/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('token') }
        }, 15000);
        const d = await res.json();
        if (d.success) {
            alert(d.message);
            signOutSession();
        } else {
            alert('Error: ' + d.error);
        }
    } catch (e) {
        alert('Failed to reach account deletion API.');
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const avatarInput = document.getElementById('avatar-input');
    if (avatarInput) {
        avatarInput.addEventListener('change', function () {
            uploadAvatar(avatarInput.files && avatarInput.files[0]);
            avatarInput.value = '';   // picking the same file again still fires
        });
    }

    // Telegram init lives in /js/telegram.js so both pages share one path.

    const token = localStorage.getItem('token');
    if (!token) {
        // '/' is the marketing page now; an unsigned visitor belongs at sign-in.
        window.location.replace('/login');
        return;
    }

    const targetInput = document.getElementById('target-domain-input');
    if (targetInput) {
        targetInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                executeTargetAssessment();
            }
        });
    }

    // The topology script must be present, otherwise the panel would sit empty
    // with no explanation for the operator.
    if (!window.TriScoutTopology) {
        const wrap = document.getElementById('topology-scroll-wrap');
        if (wrap) {
            const msg = document.createElement('div');
            msg.className = 'w-full p-6 text-xs text-[#ffb4ab] border border-red-400/60 bg-red-950/40';
            msg.textContent = 'Topology module did not load. Hard-reload the page (Ctrl+F5 / Cmd+Shift+R) to clear the cached script.';
            wrap.appendChild(msg);
        }
    }

    renderScanHistory();

    fetchWithTimeout('/api/scan-history', {
        headers: { 'Authorization': 'Bearer ' + token }
    }, 8000)
        .then(r => r.ok ? r.json() : null)
        .then(data => {
            if (data && data.success && Array.isArray(data.history) && data.history.length > 0) {
                renderScanHistory(data.history.map(h => ({
                    target: h.target,
                    ip: '',
                    score: h.score,
                    time: h.time ? new Date(h.time).toLocaleString() : '',
                    // What changed since the previous scan of this target. Both
                    // are null on a first scan, and render as nothing rather
                    // than as a zero that reads like good news.
                    scoreDelta: h.scoreDelta,
                    change: h.change
                })));
            }
        })
        .catch(() => {});

    const savedReport = localStorage.getItem('triscout_report');
    const savedTarget = localStorage.getItem('triscout_target');
    if (savedReport && savedTarget) {
        const preview = document.getElementById('reportPreview');
        if (preview) preview.textContent = 'TARGET: ' + savedTarget + '\n\n' + savedReport;
    }

    try {
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        const user = payload.user || 'Operator';
        setText('navProfileName', user);
        setText('profileName', user);

        const actionsEl = document.getElementById('profileActions');
        if (payload.provider === 'github' || payload.provider === 'registered') {
            setText('profileRole', payload.provider === 'github'
                ? 'GitHub OAuth Verified Operator'
                : ('Registered Operator (' + (payload.email || 'Verified') + ')'));

            if (payload.avatar && /^(https:\/\/|data:image\/)/.test(payload.avatar)) {
                const img1 = document.createElement('img');
                img1.src = payload.avatar;
                img1.alt = user;
                img1.className = 'w-full h-full object-cover';
                const av1 = document.getElementById('navProfileAvatar');
                const av2 = document.getElementById('profileAvatar');
                av1.innerHTML = ''; av1.appendChild(img1);
                av2.innerHTML = ''; av2.appendChild(img1.cloneNode(true));
            }
            actionsEl.innerHTML =
                '<button type="button" data-action="signout" class="p-3 bg-[#091e3d] hover:bg-[#1c539e] text-white border border-[#bae0ff]/60 uppercase font-bold cursor-pointer">Sign Out Session</button>' +
                '<button type="button" data-action="delete-account" class="p-3 bg-red-950/75 hover:bg-red-900 text-red-200 uppercase font-bold border border-red-400/70 cursor-pointer">Delete Account Data</button>';
        } else {
            setText('profileRole', 'System Administrator (Local Env)');
            actionsEl.innerHTML =
                '<div class="p-3 bg-[#091e3d] border border-[#bae0ff]/40 text-[#bae0ff]">Local Admin managed via Environment Variables.</div>' +
                '<button type="button" data-action="signout" class="p-3 bg-red-950/75 hover:bg-red-900 text-red-200 border border-red-400/70 uppercase font-bold cursor-pointer">Sign Out Session</button>';
        }
    } catch (e) {}

    const path = window.location.pathname.replace('/', '');
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    if (tabParam) {
        switchTab(null, tabParam);
    } else if (['reports', 'cli', 'project', 'profile'].includes(path)) {
        switchTab(null, path);
    } else if (path === 'about') {
        switchTab(null, 'profile');
    }
});
