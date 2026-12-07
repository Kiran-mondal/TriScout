/* ============================================================================
   TriScout v2.4 Synchronized Blueprint SVG Tree Topology Engine
   - Rich SVG HUD Node Cards with inline vector icons (no empty void)
   - Technical CAD Blueprint backdrop (dual grid, radar rings, reticle ticks)
   - Animated SVG data-flow pulses along active Bezier connectors
   - Mobile-safe horizontal scroll & zoom + IDN Homograph / Punycode node sync
   ============================================================================ */
(function () {
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const STATUS_STYLES = {
        root:     { stroke: '#39ff88', fill: '#10315f', accent: '#39ff88', text: '#39ff88', glow: '#39ff88' },
        folder:   { stroke: '#7ce0ff', fill: '#0e2b54', accent: '#7ce0ff', text: '#bae0ff', glow: '#7ce0ff' },
        secure:   { stroke: '#39ff88', fill: '#0a2a24', accent: '#39ff88', text: '#86efac', glow: '#39ff88' },
        info:     { stroke: '#7ce0ff', fill: '#0e2b54', accent: '#7ce0ff', text: '#bae0ff', glow: '#7ce0ff' },
        warning:  { stroke: '#fcd34d', fill: '#331c08', accent: '#fcd34d', text: '#fde68a', glow: '#fcd34d' },
        critical: { stroke: '#ffb4ab', fill: '#3b0d14', accent: '#ff6b6b', text: '#ffb4ab', glow: '#ff6b6b' }
    };

    const ICON_PATHS = {
        target:  'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm0 2.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
        network: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM2.5 8h11M8 1.5c1.9 1.9 2.6 4.1 2.6 6.5S9.9 12.6 8 14.5C6.1 12.6 5.4 10.4 5.4 8S6.1 3.4 8 1.5Z',
        lock:    'M4.5 7V5.2a3.5 3.5 0 1 1 7 0V7M3.5 7h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z',
        shield:  'M8 1.5 2.8 3.6v4.1c0 3.2 2.2 5.9 5.2 6.8 3-.9 5.2-3.6 5.2-6.8V3.6L8 1.5Z',
        port:    'M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Zm2.3 3 2.2 1.8-2.2 1.8M8.2 10h3',
        dom:     'M5.5 4.2 2 8l3.5 3.8M10.5 4.2 14 8l-3.5 3.8M9 3.5 7 12.5',
        alert:   'M8 2 1.8 13h12.4L8 2Zm0 4.2v3.3M8 11.4v.4',
        grade:   'M8 1.8 9.9 5.6l4.2.6-3 3 .7 4.2L8 11.4l-3.8 2 .7-4.2-3-3 4.2-.6L8 1.8Z'
    };

    let treeRoot = null;
    let selectedNodeId = null;
    let lastExpandedParentId = null;
    let currentScale = 1;
    let baseSvgHeight = 360;
    let isDemoMode = true;

    function createSvgEl(tag, attrs = {}) {
        const el = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) {
            el.setAttribute(k, String(v));
        }
        return el;
    }

    function truncateText(str, maxLen) {
        const s = String(str || '').trim();
        return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
    }

    function prefersReducedMotion() {
        return typeof window !== 'undefined' &&
            window.matchMedia &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function buildDemoTree() {
        isDemoMode = true;
        return {
            id: 'root-demo',
            label: 'target.demo',
            sublabel: 'Go + Py + IDN',
            icon: 'target',
            status: 'root',
            detail: 'Interactive topology preview. Run a real scan in Target Scanner to sync live Go (IDN Punycode, TLS, DNS, Ports) and Python (OWASP Grade) telemetry.',
            expanded: true,
            children: [
                {
                    id: 'demo-net',
                    label: 'Network & IDN',
                    sublabel: '3 live probes',
                    icon: 'network',
                    status: 'folder',
                    detail: 'Decodes Punycode/IDN homograph spoofs, checks IPv4/SPF/DMARC, and inspects TLS certs.',
                    expanded: true,
                    children: [
                        { id: 'demo-idn', label: 'IDN / Punycode', sublabel: 'Homograph Guard', icon: 'shield', status: 'secure', detail: 'Decodes xn-- domains and detects Cyrillic/Greek lookalike brand spoofing.' },
                        { id: 'demo-tls', label: 'TLS 1.3 Certificate', sublabel: 'X.509 Expiry Check', icon: 'lock', status: 'secure', detail: 'Inspects negotiated TLS protocol version, issuer, and remaining validity days.' },
                        { id: 'demo-http', label: 'HTTP Edge Probe', sublabel: 'Status & Latency', icon: 'network', status: 'secure', detail: 'Measures passive HTTP status code and edge response latency.' }
                    ]
                },
                {
                    id: 'demo-hdr',
                    label: 'Security Headers',
                    sublabel: '3 controls',
                    icon: 'shield',
                    status: 'folder',
                    detail: 'Displays only security headers verified as active on the scanned website.',
                    expanded: true,
                    children: [
                        { id: 'demo-hsts', label: 'HSTS Policy', sublabel: 'HTTPS Strict', icon: 'shield', status: 'secure', detail: 'Displayed when Strict-Transport-Security is enforced.' },
                        { id: 'demo-csp', label: 'CSP Defense', sublabel: 'XSS Policy', icon: 'shield', status: 'secure', detail: 'Displayed when Content-Security-Policy is present.' },
                        { id: 'demo-mime', label: 'MIME nosniff', sublabel: 'Content-Type', icon: 'shield', status: 'secure', detail: 'Displayed when X-Content-Type-Options: nosniff is active.' }
                    ]
                },
                {
                    id: 'demo-ports',
                    label: 'Open Ports',
                    sublabel: 'Go TCP Probe',
                    icon: 'port',
                    status: 'folder',
                    detail: 'Lists common public ports (21, 22, 80, 443, 3306, 5432) detected by the Go engine.',
                    expanded: false,
                    children: [
                        { id: 'demo-p80', label: '80 / HTTP', sublabel: 'Web Transport', icon: 'port', status: 'info', detail: 'Standard HTTP listener detected during safe public port check.' },
                        { id: 'demo-p443', label: '443 / HTTPS', sublabel: 'Encrypted Web', icon: 'lock', status: 'secure', detail: 'Standard HTTPS TLS port open for secure web traffic.' }
                    ]
                },
                {
                    id: 'demo-risk',
                    label: 'Risk & OWASP',
                    sublabel: 'Python Engine',
                    icon: 'grade',
                    status: 'folder',
                    detail: 'Summarizes Python risk tier, security grade (A+ to F), and OWASP Top 10 priority fixes.',
                    expanded: false,
                    children: [
                        { id: 'demo-grade', label: 'Posture Grade', sublabel: 'A+ to F Tier', icon: 'grade', status: 'secure', detail: 'Calculated by /api/processor from controls, IDN homograph checks, TLS health, and ports.' }
                    ]
                }
            ]
        };
    }

    function buildTreeFromScan(scan) {
        isDemoMode = false;
        const checks = Array.isArray(scan.checks) ? scan.checks : [];
        const report = String(scan.report || '');

        const statusMatch = report.match(/(?:HTTP Status\s+|HTTP\s+)(\d{3})/i);
        const domMatch = report.match(/(?:DOM Surface:|DOM:)\s+(\d+)\s+Script\(s\),\s+(\d+)\s+Form\(s\)/i);
        const titleMatch = report.match(/(?:Scraped Page Title:|Page Title:)\s+([^\n|]+)/i);

        const httpStatus = scan.httpStatus || (statusMatch ? statusMatch[1] : null);
        const scriptCount = domMatch ? parseInt(domMatch[1], 10) : 0;
        const formCount = domMatch ? parseInt(domMatch[2], 10) : 0;
        const pageTitle = titleMatch ? titleMatch[1].trim() : null;

        const findCheck = (needle) => checks.find(c => String(c.name || '').toLowerCase().includes(needle));
        const branches = [];

        // 1. Network, IDN/Punycode, DNS & TLS
        const netChildren = [];
        if (scan.idn) {
            const v = scan.idn.verdict || 'CLEAN_ASCII';
            const idnStatus = v === 'SPOOFED_HOMOGRAPH' ? 'critical' : (v === 'SUSPICIOUS_IDN' ? 'warning' : (v === 'LEGITIMATE_IDN' ? 'info' : 'secure'));
            netChildren.push({
                id: 'net-idn',
                label: scan.idn.isIdn ? truncateText(scan.idn.unicode, 18) : 'Clean ASCII',
                sublabel: scan.idn.isIdn ? `Puny: ${truncateText(scan.idn.punycode, 14)}` : 'IDN Verified',
                icon: idnStatus === 'critical' || idnStatus === 'warning' ? 'alert' : 'shield',
                status: idnStatus,
                detail: scan.idn.reason || 'IDN & Punycode check completed.'
            });
        }
        if (scan.ip && scan.ip !== 'Resolved via Backend') {
            netChildren.push({
                id: 'net-ip',
                label: scan.ip,
                sublabel: 'Resolved IPv4',
                icon: 'network',
                status: 'info',
                detail: `Public IPv4 address ${scan.ip} resolved for ${scan.host}.`
            });
        }
        if (httpStatus && Number(httpStatus) > 0) {
            netChildren.push({
                id: 'net-http',
                label: `HTTP ${httpStatus}`,
                sublabel: `${scan.latency} ms`,
                icon: 'network',
                status: Number(httpStatus) < 400 ? 'secure' : 'warning',
                detail: `Target responded with HTTP ${httpStatus} in ${scan.latency} ms.`
            });
        }
        if (scan.tls && scan.tls.enabled) {
            const days = typeof scan.tls.daysLeft === 'number' ? scan.tls.daysLeft : null;
            const tlsStatus = days !== null && days <= 7 ? 'critical' : (days !== null && days <= 21 ? 'warning' : 'secure');
            netChildren.push({
                id: 'net-tls',
                label: scan.tls.version || 'TLS Active',
                sublabel: days !== null ? `${days}d cert left` : (scan.tls.issuer || 'Verified'),
                icon: 'lock',
                status: tlsStatus,
                detail: `Negotiated ${scan.tls.version || 'TLS'} | Issuer: ${scan.tls.issuer || 'Unknown'} | Expires in ${days !== null ? days + ' day(s)' : 'N/A'}.`
            });
        }
        if (scan.dns && (typeof scan.dns.hasSpf === 'boolean' || typeof scan.dns.hasDmarc === 'boolean')) {
            const both = scan.dns.hasSpf && scan.dns.hasDmarc;
            const none = !scan.dns.hasSpf && !scan.dns.hasDmarc;
            netChildren.push({
                id: 'net-mail',
                label: 'SPF / DMARC',
                sublabel: `SPF:${scan.dns.hasSpf ? 'ON' : 'NO'} • DMARC:${scan.dns.hasDmarc ? 'ON' : 'NO'}`,
                icon: 'shield',
                status: both ? 'secure' : (none ? 'warning' : 'info'),
                detail: `Email spoofing records on ${scan.host}: SPF=${scan.dns.hasSpf ? 'Present' : 'Missing'}, DMARC=${scan.dns.hasDmarc ? 'Present' : 'Missing'}.`
            });
        }
        const rateCheck = findCheck('rate limiting');
        if (rateCheck && rateCheck.status === 'SECURE') {
            netChildren.push({
                id: 'net-waf',
                label: 'WAF / Rate Limit',
                sublabel: 'Edge Active',
                icon: 'shield',
                status: 'secure',
                detail: rateCheck.detail
            });
        }
        if (netChildren.length > 0) {
            branches.push({
                id: 'branch-net',
                label: 'Network & IDN',
                sublabel: `${netChildren.length} verified`,
                icon: 'network',
                status: 'folder',
                detail: `Live network, IDN/Punycode, DNS, and TLS telemetry detected on ${scan.host}.`,
                expanded: true,
                children: netChildren
            });
        }

        // 2. Open Common Ports
        const openPorts = Array.isArray(scan.openPorts) ? scan.openPorts : [];
        if (openPorts.length > 0) {
            const sensitiveCritical = new Set([3306, 5432]);
            const sensitiveWarn = new Set([21, 22]);
            const portChildren = openPorts.map(p => {
                const st = sensitiveCritical.has(p.port) ? 'critical' : (sensitiveWarn.has(p.port) ? 'warning' : (p.port === 443 ? 'secure' : 'info'));
                return {
                    id: `port-${p.port}`,
                    label: `Port ${p.port} / ${p.service || 'TCP'}`,
                    sublabel: st === 'critical' ? 'Exposed DB!' : (st === 'warning' ? 'Review Access' : 'Open'),
                    icon: p.port === 443 ? 'lock' : 'port',
                    status: st,
                    detail: `Public TCP port ${p.port} (${p.service || 'TCP'}) responded as open on ${scan.ip}.`
                };
            });
            const hasRiskyPort = portChildren.some(p => p.status === 'critical' || p.status === 'warning');
            branches.push({
                id: 'branch-ports',
                label: 'Open Ports',
                sublabel: `${portChildren.length} open`,
                icon: 'port',
                status: hasRiskyPort ? 'warning' : 'folder',
                detail: `Common public TCP ports discovered by Go scanner on ${scan.host}.`,
                expanded: true,
                children: portChildren
            });
        }

        // 3. Active Security Headers
        const activeHeaders = [];
        const headerMappings = [
            { needle: 'hsts', id: 'hdr-hsts', label: 'HSTS Policy', sub: 'HTTPS Strict' },
            { needle: 'csp', id: 'hdr-csp', label: 'CSP Header', sub: 'XSS Policy' },
            { needle: 'mime', id: 'hdr-mime', label: 'MIME nosniff', sub: 'Content-Type' },
            { needle: 'isolation', id: 'hdr-iso', label: 'Frame / COOP', sub: 'Isolated' },
            { needle: 'cors', id: 'hdr-cors', label: 'Origin Locked', sub: 'CORS Strict' }
        ];
        for (const hm of headerMappings) {
            const c = findCheck(hm.needle);
            if (c && c.status === 'SECURE') {
                activeHeaders.push({
                    id: hm.id,
                    label: hm.label,
                    sublabel: hm.sub,
                    icon: 'shield',
                    status: 'secure',
                    detail: c.detail
                });
            }
        }
        if (activeHeaders.length > 0) {
            branches.push({
                id: 'branch-headers',
                label: 'Security Headers',
                sublabel: `${activeHeaders.length} present`,
                icon: 'shield',
                status: 'folder',
                detail: `Security headers verified as present in ${scan.host}'s HTTP response.`,
                expanded: true,
                children: activeHeaders
            });
        }

        // 4. DOM & Surface Assets
        const domChildren = [];
        if (pageTitle && pageTitle !== 'Untitled Document') {
            domChildren.push({
                id: 'dom-title',
                label: truncateText(pageTitle, 20),
                sublabel: 'HTML <title>',
                icon: 'dom',
                status: 'info',
                detail: `Document title parsed from HTML: "${pageTitle}".`
            });
        }
        if (scriptCount > 0) {
            domChildren.push({
                id: 'dom-scripts',
                label: `${scriptCount} Script(s)`,
                sublabel: '<script> surface',
                icon: 'dom',
                status: 'info',
                detail: `Detected ${scriptCount} <script> element(s) in the public HTML surface.`
            });
        }
        if (formCount > 0) {
            const formCheck = findCheck('clean input');
            domChildren.push({
                id: 'dom-forms',
                label: `${formCount} Form(s)`,
                sublabel: '<form> surface',
                icon: 'dom',
                status: formCheck && formCheck.status === 'CRITICAL' ? 'critical' : 'info',
                detail: formCheck ? formCheck.detail : `Detected ${formCount} <form> element(s) on the page.`
            });
        }
        const cookieCheck = findCheck('cookie') || findCheck('session');
        if (cookieCheck && !String(cookieCheck.detail || '').toLowerCase().includes('stateless')) {
            domChildren.push({
                id: 'dom-cookies',
                label: 'Set-Cookie',
                sublabel: cookieCheck.status === 'SECURE' ? 'Hardened' : 'Weak Flags',
                icon: 'lock',
                status: cookieCheck.status === 'SECURE' ? 'secure' : 'warning',
                detail: cookieCheck.detail
            });
        }
        if (domChildren.length > 0) {
            branches.push({
                id: 'branch-dom',
                label: 'DOM & Surface',
                sublabel: `${domChildren.length} detected`,
                icon: 'dom',
                status: 'folder',
                detail: `Public HTML elements and session cookies detected on ${scan.host}.`,
                expanded: false,
                children: domChildren
            });
        }

        // 5. Python Risk Intelligence & Active Exposures (including IDN Homograph Spoofs)
        const riskChildren = [];
        if (scan.idn && (scan.idn.verdict === 'SPOOFED_HOMOGRAPH' || scan.idn.verdict === 'SUSPICIOUS_IDN')) {
            riskChildren.push({
                id: 'risk-idn',
                label: scan.idn.verdict === 'SPOOFED_HOMOGRAPH' ? 'Homograph Spoof' : 'Lookalike IDN',
                sublabel: scan.idn.impersonatedBrand ? `Fake "${scan.idn.impersonatedBrand}"` : scan.idn.unicode,
                icon: 'alert',
                status: scan.idn.verdict === 'SPOOFED_HOMOGRAPH' ? 'critical' : 'warning',
                detail: scan.idn.reason
            });
        }
        if (scan.analysis && scan.analysis.success) {
            const grade = scan.analysis.grade || '--';
            const tier = scan.analysis.riskLevel || 'INFO';
            const gradeStatus = (grade === 'A+' || grade === 'A' || grade === 'B') ? 'secure' : (grade === 'C' ? 'warning' : 'critical');
            riskChildren.push({
                id: 'py-grade',
                label: `Grade ${grade} (${tier})`,
                sublabel: `${scan.analysis.totalFindings || 0} OWASP item(s)`,
                icon: 'grade',
                status: gradeStatus,
                detail: `Python Risk Engine graded ${scan.host} as ${grade} (${tier}) with ${scan.analysis.totalFindings || 0} prioritized remediation item(s).`
            });
        }
        const leakCheck = findCheck('leaked keys');
        if (leakCheck && leakCheck.status === 'CRITICAL') {
            riskChildren.push({ id: 'risk-keys', label: 'Exposed Keys', sublabel: 'CRITICAL', icon: 'alert', status: 'critical', detail: leakCheck.detail });
        }
        const errCheck = findCheck('safe error');
        if (errCheck && errCheck.status === 'CRITICAL') {
            riskChildren.push({ id: 'risk-err', label: 'Stack / SQL Leak', sublabel: 'CRITICAL', icon: 'alert', status: 'critical', detail: errCheck.detail });
        }
        const fpCheck = findCheck('fingerprint');
        if (fpCheck && fpCheck.status === 'WARNING') {
            riskChildren.push({ id: 'risk-fp', label: 'X-Powered-By', sublabel: 'Exposed', icon: 'alert', status: 'warning', detail: fpCheck.detail });
        }
        const dbgCheck = findCheck('log flowing');
        if (dbgCheck && dbgCheck.status === 'WARNING') {
            riskChildren.push({ id: 'risk-dbg', label: 'Debug / .map', sublabel: 'Exposed', icon: 'alert', status: 'warning', detail: dbgCheck.detail });
        }
        const corsCheck = findCheck('cors');
        if (corsCheck && corsCheck.status === 'WARNING') {
            riskChildren.push({ id: 'risk-cors', label: 'Open CORS', sublabel: 'Wildcard', icon: 'alert', status: 'warning', detail: corsCheck.detail });
        }
        if (riskChildren.length > 0) {
            const hasAlert = riskChildren.some(r => r.status === 'critical' || r.status === 'warning');
            branches.push({
                id: 'branch-risks',
                label: hasAlert ? 'Risks & OWASP' : 'Risk Grade',
                sublabel: `${riskChildren.length} item(s)`,
                icon: hasAlert ? 'alert' : 'grade',
                status: hasAlert ? 'warning' : 'folder',
                detail: `Python OWASP risk intelligence and active exposures detected on ${scan.host}.`,
                expanded: true,
                children: riskChildren
            });
        }

        const displayHost = (scan.idn && scan.idn.isIdn && scan.idn.unicode) ? scan.idn.unicode : scan.host;
        const gradeBadge = scan.analysis && scan.analysis.grade ? ` • Grade ${scan.analysis.grade}` : '';
        return {
            id: 'root-live',
            label: truncateText(displayHost, 18),
            sublabel: `Score ${scan.score}/100${gradeBadge}`,
            icon: 'target',
            status: scan.score >= 80 ? 'root' : (scan.score >= 50 ? 'warning' : 'critical'),
            detail: `Live synchronized tree for ${scan.target} (${scan.ip}) via ${scan.engine || 'TriScout'}. Mapped ${branches.length} active branch(es).`,
            expanded: true,
            children: branches
        };
    }

    function computeTreeLayout(root) {
        const COL_X = [118, 416, 728];
        const CARD_SIZES = [
            { w: 176, h: 52 },
            { w: 192, h: 46 },
            { w: 206, h: 42 }
        ];
        const ROW_GAP = 56;
        const TOP_PAD = 46;
        const nodes = [];
        const edges = [];
        let leafIndex = 0;

        function traverse(node, depth, parent) {
            const hasChildren = Array.isArray(node.children) && node.children.length > 0;
            const visibleChildren = hasChildren && node.expanded ? node.children : [];
            const colIdx = Math.min(depth, COL_X.length - 1);
            const x = COL_X[colIdx];
            const size = CARD_SIZES[colIdx];
            let y = TOP_PAD;

            if (visibleChildren.length === 0) {
                y = TOP_PAD + leafIndex * ROW_GAP;
                leafIndex++;
            } else {
                const childLayouts = visibleChildren.map(child => traverse(child, depth + 1, node));
                const firstY = childLayouts[0].y;
                const lastY = childLayouts[childLayouts.length - 1].y;
                y = (firstY + lastY) / 2;
            }

            const placed = { node, depth, x, y, w: size.w, h: size.h, parent };
            nodes.push(placed);
            if (parent) {
                edges.push({ parentNode: parent, childPlaced: placed });
            }
            return placed;
        }

        traverse(root, 0, null);

        const posById = new Map(nodes.map(n => [n.node.id, n]));
        const resolvedEdges = edges.map(e => ({
            from: posById.get(e.parentNode.id),
            to: e.childPlaced
        }));

        const totalHeight = Math.max(340, TOP_PAD * 2 + Math.max(1, leafIndex - 1) * ROW_GAP);
        return { nodes, edges: resolvedEdges, width: 880, height: totalHeight };
    }

    function updateNodeInspector(node) {
        selectedNodeId = node.id;
        const detailEl = document.getElementById('tele-inspector-detail');
        if (detailEl) {
            detailEl.textContent = `[${node.label}] ${node.detail || ''}`;
        }
    }

    function appendBackdropArtwork(svg, layout, rootPlaced) {
        const defs = createSvgEl('defs');

        const smallGrid = createSvgEl('pattern', { id: 'bp-grid-sm', width: 24, height: 24, patternUnits: 'userSpaceOnUse' });
        smallGrid.appendChild(createSvgEl('path', { d: 'M 24 0 L 0 0 0 24', fill: 'none', stroke: '#bae0ff', 'stroke-opacity': '0.06', 'stroke-width': '0.75' }));
        defs.appendChild(smallGrid);

        const bigGrid = createSvgEl('pattern', { id: 'bp-grid-lg', width: 96, height: 96, patternUnits: 'userSpaceOnUse' });
        bigGrid.appendChild(createSvgEl('rect', { width: 96, height: 96, fill: 'url(#bp-grid-sm)' }));
        bigGrid.appendChild(createSvgEl('path', { d: 'M 96 0 L 0 0 0 96', fill: 'none', stroke: '#7ce0ff', 'stroke-opacity': '0.11', 'stroke-width': '0.9' }));
        defs.appendChild(bigGrid);

        const cxPct = Math.round((rootPlaced.x / layout.width) * 100) + '%';
        const cyPct = Math.round((rootPlaced.y / layout.height) * 100) + '%';
        const spot = createSvgEl('radialGradient', { id: 'topo-core-glow', cx: cxPct, cy: cyPct, r: '55%' });
        spot.appendChild(createSvgEl('stop', { offset: '0%', 'stop-color': '#39ff88', 'stop-opacity': '0.12' }));
        spot.appendChild(createSvgEl('stop', { offset: '45%', 'stop-color': '#7ce0ff', 'stop-opacity': '0.05' }));
        spot.appendChild(createSvgEl('stop', { offset: '100%', 'stop-color': '#091e3d', 'stop-opacity': '0' }));
        defs.appendChild(spot);

        const glowFilter = createSvgEl('filter', { id: 'topo-node-glow', x: '-25%', y: '-25%', width: '150%', height: '150%' });
        glowFilter.appendChild(createSvgEl('feGaussianBlur', { stdDeviation: '3.2', result: 'blur' }));
        const merge = createSvgEl('feMerge');
        merge.appendChild(createSvgEl('feMergeNode', { in: 'blur' }));
        merge.appendChild(createSvgEl('feMergeNode', { in: 'SourceGraphic' }));
        glowFilter.appendChild(merge);
        defs.appendChild(glowFilter);

        svg.appendChild(defs);

        svg.appendChild(createSvgEl('rect', { width: '100%', height: '100%', fill: 'url(#bp-grid-lg)' }));
        svg.appendChild(createSvgEl('rect', { width: '100%', height: '100%', fill: 'url(#topo-core-glow)' }));

        const radarGroup = createSvgEl('g', { opacity: '0.22', 'pointer-events': 'none' });
        [96, 178, 270].forEach((r, idx) => {
            radarGroup.appendChild(createSvgEl('circle', {
                cx: rootPlaced.x,
                cy: rootPlaced.y,
                r: r,
                fill: 'none',
                stroke: idx === 0 ? '#39ff88' : '#7ce0ff',
                'stroke-width': '0.85',
                'stroke-dasharray': idx === 1 ? '4 6' : '2 6',
                'stroke-opacity': idx === 0 ? '0.45' : '0.28'
            }));
        });
        svg.appendChild(radarGroup);

        const guideGroup = createSvgEl('g', { opacity: '0.32', 'pointer-events': 'none' });
        const colMeta = [
            { x: 118, label: '01 // TARGET' },
            { x: 416, label: '02 // MODULES' },
            { x: 728, label: '03 // SIGNALS' }
        ];
        colMeta.forEach(cm => {
            const txt = createSvgEl('text', {
                x: cm.x,
                y: 16,
                fill: '#bae0ff',
                'font-family': 'JetBrains Mono',
                'font-size': '8.5',
                'letter-spacing': '1.2',
                'text-anchor': 'middle'
            });
            txt.textContent = cm.label;
            guideGroup.appendChild(txt);
        });
        svg.appendChild(guideGroup);

        const w = layout.width;
        const h = layout.height;
        const reticles = createSvgEl('g', { stroke: '#7ce0ff', 'stroke-opacity': '0.35', 'stroke-width': '1.2', fill: 'none', 'pointer-events': 'none' });
        reticles.appendChild(createSvgEl('path', { d: `M 10 22 L 10 10 L 22 10 M ${w - 22} 10 L ${w - 10} 10 L ${w - 10} 22 M 10 ${h - 22} L 10 ${h - 10} L 22 ${h - 10} M ${w - 22} ${h - 10} L ${w - 10} ${h - 10} L ${w - 10} ${h - 22}` }));
        svg.appendChild(reticles);
    }

    function applySvgZoom() {
        const svg = document.getElementById('topology-svg');
        const label = document.getElementById('topo-zoom-level');
        if (!svg) return;
        svg.style.transform = '';
        svg.style.minWidth = Math.round(620 * currentScale) + 'px';
        svg.style.width = currentScale > 1 ? Math.round(100 * currentScale) + '%' : '100%';
        svg.style.height = Math.round(baseSvgHeight * currentScale) + 'px';
        if (label) label.textContent = Math.round(currentScale * 100) + '%';
    }

    function renderTree(animateParentId = null) {
        const svg = document.getElementById('topology-svg');
        if (!svg || !treeRoot) return;

        const layout = computeTreeLayout(treeRoot);
        const rootPlaced = layout.nodes[0];
        svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
        baseSvgHeight = Math.min(580, Math.max(340, layout.height));
        applySvgZoom();

        const wrap = document.getElementById('topology-scroll-wrap');
        if (wrap && animateParentId === 'ALL') {
            wrap.scrollLeft = 0;
        }

        while (svg.firstChild) svg.removeChild(svg.firstChild);

        appendBackdropArtwork(svg, layout, rootPlaced);

        const reducedMotion = prefersReducedMotion();

        const edgeLayer = createSvgEl('g');
        layout.edges.forEach((edge, idx) => {
            const x1 = edge.from.x + edge.from.w / 2;
            const y1 = edge.from.y;
            const x2 = edge.to.x - edge.to.w / 2;
            const y2 = edge.to.y;
            const midX = (x1 + x2) / 2;
            const dStr = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
            const style = STATUS_STYLES[edge.to.node.status] || STATUS_STYLES.info;

            edgeLayer.appendChild(createSvgEl('path', {
                d: dStr,
                fill: 'none',
                stroke: style.stroke,
                'stroke-width': '4.5',
                'stroke-opacity': '0.1'
            }));

            const path = createSvgEl('path', {
                d: dStr,
                fill: 'none',
                stroke: style.stroke,
                'stroke-width': edge.to.node.status === 'critical' ? '2.1' : '1.6',
                'stroke-opacity': '0.78'
            });
            edgeLayer.appendChild(path);

            edgeLayer.appendChild(createSvgEl('circle', { cx: x1, cy: y1, r: 2.5, fill: style.stroke, opacity: '0.85' }));
            edgeLayer.appendChild(createSvgEl('circle', { cx: x2, cy: y2, r: 2.5, fill: style.stroke, opacity: '0.85' }));

            if (!reducedMotion) {
                const pulse = createSvgEl('circle', {
                    r: '2.4',
                    fill: style.stroke,
                    opacity: '0.9'
                });
                const anim = createSvgEl('animateMotion', {
                    dur: `${(2.6 + (idx % 4) * 0.45).toFixed(2)}s`,
                    begin: `${((idx % 5) * 0.35).toFixed(2)}s`,
                    repeatCount: 'indefinite',
                    path: dStr
                });
                pulse.appendChild(anim);
                edgeLayer.appendChild(pulse);
               }
           const shouldAnimate = !reducedMotion && (animateParentId === 'ALL' || animateParentId === edge.from.node.id);
            if (shouldAnimate) {
                requestAnimationFrame(() => {
                    try {
                        const len = path.getTotalLength();
                        path.style.strokeDasharray = `${len}`;
                        path.style.strokeDashoffset = `${len}`;
                        path.getBoundingClientRect();
                        path.style.transition = 'stroke-dashoffset 0.42s cubic-bezier(0.22, 1, 0.36, 1)';
                        path.style.strokeDashoffset = '0';
                    } catch (err) {}
                });
            }
        });
        svg.appendChild(edgeLayer);

        const nodeLayer = createSvgEl('g');
        for (const item of layout.nodes) {
            const { node, x, y, w, h, parent } = item;
            const halfW = w / 2;
            const halfH = h / 2;
            const hasChildren = Array.isArray(node.children) && node.children.length > 0;
            const style = STATUS_STYLES[node.status] || STATUS_STYLES.info;
            const isSelected = selectedNodeId === node.id;

            const g = createSvgEl('g', {
                class: 'tree-node-group',
                transform: `translate(${x}, ${y})`,
                style: 'cursor: pointer;'
            });

            const inner = createSvgEl('g');
            if (!reducedMotion && (animateParentId === 'ALL' || (parent && parent.id === animateParentId))) {
                inner.setAttribute('class', 'tree-node-enter');
            }

            const cardRect = createSvgEl('rect', {
                x: -halfW,
                y: -halfH,
                width: w,
                height: h,
                rx: '5',
                fill: style.fill,
                'fill-opacity': '0.94',
                stroke: style.stroke,
                'stroke-width': isSelected ? '2' : (node.status === 'root' ? '1.7' : '1.15'),
                'stroke-opacity': isSelected ? '1' : '0.72'
            });
            if (isSelected || node.status === 'root') {
                cardRect.setAttribute('filter', 'url(#topo-node-glow)');
            }
            inner.appendChild(cardRect);

            inner.appendChild(createSvgEl('rect', {
                x: -halfW,
                y: -halfH + 4,
                width: '3.5',
                height: h - 8,
                rx: '1.5',
                fill: style.accent
            }));

            const iconBoxX = -halfW + 11;
            const iconBoxY = -12;
            inner.appendChild(createSvgEl('rect', {
                x: iconBoxX,
                y: iconBoxY,
                width: '24',
                height: '24',
                rx: '4',
                fill: '#071730',
                stroke: style.stroke,
                'stroke-width': '0.8',
                'stroke-opacity': '0.45'
            }));

            const iconKey = ICON_PATHS[node.icon] ? node.icon : (hasChildren ? 'shield' : 'network');
            const iconG = createSvgEl('g', { transform: `translate(${iconBoxX + 4}, ${iconBoxY + 4})` });
            iconG.appendChild(createSvgEl('path', {
                d: ICON_PATHS[iconKey],
                fill: 'none',
                stroke: style.stroke,
                'stroke-width': '1.35',
                'stroke-linecap': 'round',
                'stroke-linejoin': 'round'
            }));
            inner.appendChild(iconG);

            const textX = iconBoxX + 31;
            const maxChars = hasChildren ? 17 : 20;

            const labelText = createSvgEl('text', {
                x: textX,
                y: node.sublabel ? -2 : 4,
                fill: '#ffffff',
                'font-family': 'JetBrains Mono',
                'font-size': node.status === 'root' ? '11.5' : '10.5',
                'font-weight': '600',
                'text-anchor': 'start'
            });
            labelText.textContent = truncateText(node.label, maxChars);
            inner.appendChild(labelText);

            if (node.sublabel) {
                const subText = createSvgEl('text', {
                    x: textX,
                    y: 12,
                    fill: style.text,
                    'font-family': 'JetBrains Mono',
                    'font-size': '8.8',
                    'text-anchor': 'start',
                    opacity: '0.88'
                });
                subText.textContent = truncateText(node.sublabel, maxChars + 3);
                inner.appendChild(subText);
            }

            if (hasChildren) {
                const chipX = halfW - 23;
                const chipY = -9;
                inner.appendChild(createSvgEl('rect', {
                    x: chipX,
                    y: chipY,
                    width: '17',
                    height: '18',
                    rx: '3',
                    fill: '#071730',
                    'fill-opacity': '0.85',
                    stroke: style.stroke,
                    'stroke-width': '0.85',
                    'stroke-opacity': '0.45'
                }));
                const sym = createSvgEl('text', {
                    x: chipX + 8.5,
                    y: 4,
                    fill: style.stroke,
                    'font-family': 'JetBrains Mono',
                    'font-size': '11',
                    'font-weight': 'bold',
                    'text-anchor': 'middle',
                    opacity: '0.85'
                });
                sym.textContent = node.expanded ? '−' : '+';
                inner.appendChild(sym);
            }

            g.appendChild(inner);

            g.addEventListener('click', (e) => {
                e.stopPropagation();
                updateNodeInspector(node);
                if (hasChildren) {
                    node.expanded = !node.expanded;
                    lastExpandedParentId = node.expanded ? node.id : null;
                    renderTree(lastExpandedParentId);
                } else {
                    renderTree(null);
                }
            });

            nodeLayer.appendChild(g);
        }

        svg.appendChild(nodeLayer);

        const countBadge = document.getElementById('topo-probe-count');
        if (countBadge) {
            countBadge.textContent = isDemoMode
                ? `DEMO // ${layout.nodes.length} NODES`
                : `SYNCED // ${layout.nodes.length} NODES`;
        }
        const footerSummary = document.getElementById('topo-footer-summary');
        if (footerSummary) {
            footerSummary.textContent = isDemoMode
                ? 'DEMO PREVIEW // CLICK ANY NODE CARD TO INSPECT'
                : `LIVE TOPOLOGY // ${layout.nodes.length} DETECTED NODE(S)`;
        }
    }

    function setAllExpanded(node, expanded) {
        if (Array.isArray(node.children) && node.children.length > 0) {
            node.expanded = expanded;
            node.children.forEach(c => setAllExpanded(c, expanded));
        }
    }

    /* ------------------------------------------------------------------
       FAIL-SAFE RENDERING
       If anything throws while building the graph, show a readable
       message inside the panel instead of leaving an empty black box.
       ------------------------------------------------------------------ */
    function showTopologyMessage(message) {
        const wrap = document.getElementById('topology-scroll-wrap');
        if (!wrap) return;
        let box = document.getElementById('topology-fallback');
        if (!box) {
            box = document.createElement('div');
            box.id = 'topology-fallback';
            box.className = 'w-full p-6 text-xs text-[#ffb4ab] border border-red-400/60 bg-red-950/40';
            wrap.appendChild(box);
        }
        box.textContent = message;
    }

    function clearTopologyMessage() {
        const box = document.getElementById('topology-fallback');
        if (box && box.parentNode) box.parentNode.removeChild(box);
    }

    function renderSafely(kind) {
        try {
            clearTopologyMessage();
            const svg = document.getElementById('topology-svg');
            if (svg) svg.style.display = '';
            if (kind === 'scan') {
                renderTree('ALL');
            } else {
                renderTree('ALL');
            }
            return true;
        } catch (err) {
            const svg = document.getElementById('topology-svg');
            if (svg) svg.style.display = 'none';
            showTopologyMessage('Topology render failed: ' + (err && err.message ? err.message : 'unknown error') + '. Run a new scan or reload the page.');
            return false;
        }
    }

    window.zoomTopology = function (delta) {
        currentScale = delta === 0 ? 1 : Math.max(0.55, Math.min(1.4, +(currentScale + delta).toFixed(2)));
        applySvgZoom();
    };

    window.toggleAllTopologyBranches = function (expand) {
        if (!treeRoot) return;
        setAllExpanded(treeRoot, expand);
        treeRoot.expanded = true;
        try {
            renderTree(expand ? 'ALL' : null);
        } catch (err) {
            showTopologyMessage('Topology render failed: ' + (err && err.message ? err.message : 'unknown error'));
        }
    };

    window.TriScoutTopology = {
        syncFromScan: function (scan) {
            treeRoot = buildTreeFromScan(scan);
            selectedNodeId = treeRoot.id;
            updateNodeInspector(treeRoot);
            return renderSafely('scan');
        },
        resetDemo: function () {
            treeRoot = buildDemoTree();
            selectedNodeId = treeRoot.id;
            updateNodeInspector(treeRoot);
            return renderSafely('demo');
        },
        // Re-paint the existing tree — used when the overview tab becomes
        // visible again, so the diagram is never left half-drawn.
        refresh: function () {
            if (!treeRoot) return window.TriScoutTopology.resetDemo();
            return renderSafely('refresh');
        }
    };

    function bootTopology() {
        try {
            window.TriScoutTopology.resetDemo();
        } catch (err) {
            showTopologyMessage('Topology could not start: ' + (err && err.message ? err.message : 'unknown error') + '.');
        }
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', bootTopology);
    } else {
        bootTopology();
    }

    // Redraw once the layout settles (fonts, sidebar width, mobile rotation)
    window.addEventListener('load', () => {
        if (treeRoot) renderSafely('refresh');
    });
})();
