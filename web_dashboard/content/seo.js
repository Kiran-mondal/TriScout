/* ============================================================================
   SEO / AEO content
   One place for per-page metadata, the help articles, and the JSON-LD builders,
   so the server, the sitemap script and llms.txt cannot drift apart.
   ============================================================================ */

const SITE = {
    origin: 'https://triscout.quarry.dpdns.org',
    name: 'TriScout v2.4 TAC-OPS',
    org: 'TriScout',
    logo: 'https://triscout.quarry.dpdns.org/logo.svg',
    image: 'https://triscout.quarry.dpdns.org/og-image.png',
    summary: 'On-demand ethical passive cybersecurity reconnaissance console and NPM CLI toolkit for auditing HTTP security headers, DNS topology and source leaks.'
};

// Per-route metadata. Titles stay under 60 characters, descriptions under 155.
//
// `authOnly` marks a page that needs a session. Those stay out of the sitemap:
// Googlebot follows the URL, gets bounced to sign-in and records a soft 404,
// which spends crawl budget on pages that can never rank.
const PAGES = {
    '/': {
        // The root is the sign-in form. A login page has nothing for a search
        // result to show, and asking Google to index it wastes crawl budget and
        // reads as thin content for the whole domain.
        title: 'Sign in — TriScout',
        description: 'Sign in to the TriScout console with a passkey and a code by email.',
        h1: 'Sign in',
        robots: 'noindex,follow',
        keywords: ['security header scanner', 'passive reconnaissance tool', 'HTTP security audit'],
        breadcrumb: null
    },
    '/dashboard': {
        authOnly: true,
        title: 'Command Center — TriScout Passive Scanner',
        description: 'Run a 12-point passive audit of a domain: headers, TLS, DNS, open ports and leaked keys, visualised as a live target tree.',
        h1: 'Command Center',
        robots: 'index,follow',
        keywords: ['security header scan dashboard', 'passive recon console', 'website security audit tool'],
        breadcrumb: 'Command Center'
    },
    '/reports': {
        authOnly: true,
        title: 'Reports & Export — TriScout Findings',
        description: 'Export passive audit findings as PDF, JSON or CSV, or email a report. Every finding ships with a fix recommendation.',
        h1: 'Reports & Export',
        robots: 'index,follow',
        keywords: ['security report export', 'vulnerability report PDF CSV', 'email security report'],
        breadcrumb: 'Reports & Export'
    },
    '/cli': {
        authOnly: true,
        title: 'TriScout CLI — Run Passive Scans in Terminal',
        description: 'Install the TriScout CLI with npx and run passive header and leak checks in your terminal or CI pipeline.',
        h1: 'TriScout CLI',
        robots: 'index,follow',
        keywords: ['security scanner CLI', 'npx security audit', 'CI security header check'],
        breadcrumb: 'CLI Tool'
    },
    '/about': {
        // This is the only page with room to explain the product, so it carries
        // the words people search for. The architecture detail is the body.
        title: 'TriScout — Passive Security Header Scanner',
        description: 'Audit HTTP security headers, DNS topology and leaked secrets on any site you own. Passive by default, SSRF-guarded, with the fix for your platform.',
        h1: 'Passive security scanning, explained',
        robots: 'index,follow',
        keywords: ['TriScout architecture', 'passive scanner design', 'security tool stack'],
        breadcrumb: 'About'
    },
    '/project': {
        authOnly: true,
        title: 'Projects — Kiran Mondal Portfolio',
        description: 'Security and developer projects by Kiran Mondal, including the TriScout reconnaissance toolkit.',
        h1: 'My Projects',
        robots: 'index,follow',
        keywords: ['Kiran Mondal projects', 'security developer portfolio', 'cybersecurity projects India'],
        breadcrumb: 'My Projects'
    },
    '/profile': {
        title: 'Account & System — TriScout',
        description: 'Manage your TriScout operator account, session and stored scan history.',
        h1: 'Account & System',
        robots: 'noindex,nofollow',
        keywords: ['TriScout account settings'],
        breadcrumb: 'Account & System'
    },
    '/login': {
        title: 'Sign in — TriScout',
        description: 'Sign in to the TriScout console with a passkey and a code by email.',
        h1: 'Sign in',
        robots: 'noindex,nofollow',
        keywords: ['TriScout sign in'],
        breadcrumb: null
    },
    '/privacy': {
        title: 'Privacy Policy — TriScout',
        description: 'What TriScout stores: operator account data, scan logs isolated by row-level security, and how to delete it.',
        h1: 'Privacy Policy',
        robots: 'index,follow',
        keywords: ['TriScout privacy policy'],
        breadcrumb: 'Privacy'
    },
    '/terms': {
        title: 'Terms of Responsible Use — TriScout',
        description: 'TriScout may only be used on systems you own or have written permission to assess. Read the terms of use.',
        h1: 'Terms of Responsible Use',
        robots: 'index,follow',
        keywords: ['TriScout terms', 'responsible security testing'],
        breadcrumb: 'Terms'
    },
    '/help': {
        title: 'Help & Guides — TriScout',
        description: 'Straight answers about security headers, scan scores and running TriScout safely: six short guides.',
        h1: 'Help & Guides',
        robots: 'index,follow',
        keywords: ['security header help', 'how to read security scan', 'TriScout guides'],
        breadcrumb: 'Help & Guides'
    }
};

const HELP_DATE = '2026-12-13';

// Six question-led articles. Each opens with a 40-60 word direct answer, which is
// the part an AI answer engine can quote.
const HELP_ARTICLES = [
    {
        slug: 'what-the-security-score-means',
        question: 'What does a TriScout security score actually measure?',
        answer: 'TriScout runs twelve passive checks against a domain — response headers, TLS, DNS records, cookie flags and the page source — and grades the result from 0 to 100. A higher score means more of those controls are present. It is a posture summary, not a penetration test, and it never sends attack payloads.',
        sections: [
            { heading: 'What goes into the score', body: 'Each check is scored by status: SECURE findings add to the grade, while MISSING, WARNING and CRITICAL findings subtract from it. The ledger lists every check with its impact and a one-line fix, so the number is always traceable to individual findings rather than a black box.' },
            { heading: 'What the score does not tell you', body: 'A passive scan cannot find logic flaws, authentication bypasses or injection bugs in your application code. It reads what the server sends back to an ordinary request. Treat a high score as "no obvious header or exposure problems", not as "secure".' }
        ],
        faq: [
            { q: 'Is 100 a passing grade?', a: 'No single number is a pass mark. Use the ledger: fix every CRITICAL and MISSING item first, then work through NOTICE items.' },
            { q: 'Why did my score change without a code deploy?', a: 'Headers are served by your host or CDN. A platform change, a new TLS certificate or a proxy rule can move the score without any change to your repository.' }
        ],
        related: { href: '/dashboard', label: 'Run a scan in the Command Center' }
    },
    {
        slug: 'which-security-headers-to-send',
        question: 'Which HTTP security headers should every site send?',
        answer: 'Six headers cover most of the basics: Strict-Transport-Security to force HTTPS, Content-Security-Policy to limit what scripts may run, X-Frame-Options to stop clickjacking, X-Content-Type-Options: nosniff, a Referrer-Policy so other sites learn less about your visitors, and a Permissions-Policy that switches off browser features you never use.',
        sections: [
            { heading: 'Start with the safe ones', body: 'X-Content-Type-Options: nosniff and a Referrer-Policy of strict-origin-when-cross-origin are safe on almost any site and break nothing. Add X-Frame-Options: DENY unless you genuinely embed your own pages in a frame.' },
            { heading: 'CSP needs care', body: 'A Content-Security-Policy is the most valuable and the easiest to get wrong. Begin in report-only mode, remove inline scripts, then enforce. TriScout flags a missing policy as CRITICAL because it is the control that limits the damage of an injection.' },
            { heading: 'HSTS is a one-way door', body: 'Strict-Transport-Security with includeSubDomains and preload tells browsers to refuse plain HTTP for months. Confirm every subdomain serves HTTPS first, because backing out is slow.' }
        ],
        faq: [
            { q: 'Do headers affect SEO?', a: 'Indirectly. HTTPS, a working canonical and a reachable page matter to crawlers; the header values themselves are not a ranking factor.' },
            { q: 'Where do I set them?', a: 'At the server or CDN edge — in Express with res.setHeader, or in your host configuration. Setting them in a meta tag does not work for most of these.' }
        ],
        related: { href: '/dashboard', label: 'Check your headers now' }
    },
    {
        slug: 'reading-hsts-csp-findings',
        question: 'How do I read the HSTS, CSP and X-Frame-Options findings?',
        answer: 'Each finding carries a status. SECURE means the control is present and well formed. NOTICE means it exists but is weaker than it could be. MISSING means the header is absent. CRITICAL means an exposure that needs attention today, such as no Content-Security-Policy at all.',
        sections: [
            { heading: 'Fix order', body: 'Work top-down by status, not by the order they appear. CRITICAL first, then MISSING, then NOTICE, then the SECURE items you want to tighten. Each card expands to show the exact fix for that control.' },
            { heading: 'Common false alarms', body: 'A header set only on the HTML response but not on API responses will be reported as missing for the paths scanned. Some CDNs rewrite or strip headers — check the response as it leaves the edge, not as your app sends it.' }
        ],
        faq: [
            { q: 'Can I fix a finding without a deploy?', a: 'Often yes: most of these headers can be added at the CDN or reverse proxy rather than in application code.' },
            { q: 'Does a CRITICAL finding mean I have been breached?', a: 'No. It means a control is absent, which raises the impact of a future bug. It is not evidence of compromise.' }
        ],
        related: { href: '/reports', label: 'Export the findings as a report' }
    },
    {
        slug: 'run-a-scan-from-terminal',
        question: 'How do I run a TriScout scan from the terminal?',
        answer: 'Install it globally with npm install -g @kiran-mondal/triscout, or run it without installing using npx @kiran-mondal/triscout example.com. The command prints the header and leak findings for that domain in the terminal, so the same checks can run in a CI pipeline.',
        sections: [
            { heading: 'What the command does', body: 'It fetches the target over HTTPS, reads the response headers and the page source, and prints the same twelve checks the web console shows. It is passive: it does not send exploit payloads or brute-force paths.' },
            { heading: 'Putting it in CI', body: 'Because the CLI exits with output you can read, it fits a scheduled job that records the score over time. Scan only hosts you own, and keep the target list in configuration rather than hard-coded in the workflow.' }
        ],
        faq: [
            { q: 'Does it need an account?', a: 'No. The CLI runs locally and needs no sign-in. The web console uses accounts only to keep scan history separate per operator.' },
            { q: 'Can it scan an internal host?', a: 'No. Private, loopback and link-local addresses are blocked by design, in both the CLI and the web console.' }
        ],
        related: { href: '/cli', label: 'CLI usage and installation' }
    },
    {
        slug: 'what-you-may-scan',
        question: 'Is TriScout safe to run, and what am I allowed to scan?',
        answer: 'Only scan systems you own or have explicit written permission to assess. TriScout is passive — it reads public responses and never sends attack payloads — but unauthorised scanning can still breach terms of service or local law. Private and loopback addresses are blocked so it cannot be pointed at internal networks.',
        sections: [
            { heading: 'Why authorisation comes first', body: 'Passive does not mean permitted. Reading headers from a site you do not control is usually harmless, but repeated automated requests, rate limits and computer-misuse laws vary by country. Keep written authorisation for any assessment you do for a client.' },
            { heading: 'Built-in limits', body: 'The scanner refuses private, loopback, link-local and carrier-grade NAT addresses, disables redirects, and caps response size and time. Those limits exist to keep the tool on public, authorised targets.' }
        ],
        faq: [
            { q: 'Will a scan be visible to the target?', a: 'It appears as an ordinary HTTPS request in their logs, with a TriScout user agent. It does not hide itself.' },
            { q: 'Can I scan a client site?', a: 'Yes, with their written permission. Keep that permission on file for as long as you hold the results.' }
        ],
        related: { href: '/terms', label: 'Read the terms of responsible use' }
    },
    {
        slug: 'export-formats',
        question: 'Which export formats does TriScout support?',
        answer: 'Findings export as PDF for a printable report, JSON for tooling, and CSV for a spreadsheet, and the same report can be emailed through the configured SMTP relay. Every export includes the target, the score and each check with its status, impact and recommended fix.',
        sections: [
            { heading: 'Choosing a format', body: 'Use PDF when a client or manager will read it, JSON when another tool will parse it, and CSV when someone wants to filter and sort findings. All three carry the same underlying ledger, so nothing is lost between formats.' },
            { heading: 'Spreadsheet safety', body: 'Values in the report come from the scanned site, so the CSV export neutralises cells that begin with =, +, - or @ to stop a spreadsheet from executing them as a formula.' }
        ],
        faq: [
            { q: 'Can I schedule reports?', a: 'Not from the console today. Run the CLI from a scheduled job and keep its output where your team can read it.' },
            { q: 'Is the emailed report encrypted?', a: 'It uses the SMTP relay you configure. Choose a relay with TLS and treat the report as confidential.' }
        ],
        related: { href: '/reports', label: 'Open Reports & Export' }
    }
];

function helpPath(slug) {
    return `/help/${slug}`;
}

function organizationSchema() {
    return {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: SITE.org,
        url: SITE.origin + '/',
        logo: SITE.logo,
        description: SITE.summary,
        founder: { '@type': 'Person', name: 'Kiran Mondal', url: 'https://github.com/Kiran-mondal' },
        sameAs: ['https://github.com/Kiran-mondal/TriScout']
    };
}

function websiteSchema() {
    return {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: SITE.name,
        url: SITE.origin + '/',
        description: SITE.summary,
        inLanguage: 'en'
    };
}

function breadcrumbSchema(items) {
    return {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: items.map((item, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name: item.name,
            item: SITE.origin + item.path
        }))
    };
}

function faqSchema(faq) {
    return {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faq.map((entry) => ({
            '@type': 'Question',
            name: entry.q,
            acceptedAnswer: { '@type': 'Answer', text: entry.a }
        }))
    };
}

module.exports = {
    SITE,
    PAGES,
    HELP_ARTICLES,
    HELP_DATE,
    helpPath,
    organizationSchema,
    websiteSchema,
    breadcrumbSchema,
    faqSchema
};
