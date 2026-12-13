# Keyword map

One main phrase per page, with the related phrases it should also answer for.
No search volumes are listed here: they change monthly and must come from Search
Console or a keyword tool, not from guesswork.

| Page | Main phrase | Related phrases | Title used |
| --- | --- | --- | --- |
| `/` | security header scanner | passive reconnaissance tool, HTTP security audit | TriScout — Passive Security Header Scanner |
| `/dashboard` | security header scan dashboard | passive recon console, website security audit tool | Command Center — TriScout Passive Scanner |
| `/reports` | security report export | vulnerability report PDF CSV, email security report | Reports & Export — TriScout Findings |
| `/cli` | security scanner CLI | npx security audit, CI security header check | TriScout CLI — Run Passive Scans in Terminal |
| `/about` | TriScout architecture | passive scanner design, security tool stack | About TriScout — Architecture & Scope |
| `/project` | Kiran Mondal projects | security developer portfolio, cybersecurity projects India | Projects — Kiran Mondal Portfolio |
| `/profile` | TriScout account settings | — | Account & System — TriScout |
| `/privacy` | TriScout privacy policy | — | Privacy Policy — TriScout |
| `/terms` | TriScout terms | responsible security testing | Terms of Responsible Use — TriScout |
| `/help` | security header help | how to read security scan, TriScout guides | Help & Guides — TriScout |

## Help articles (AEO / GEO)

These target the question itself, not a phrase. Each opens with a 40-60 word
direct answer so an AI answer engine can quote it.

| Guide | Question it answers |
| --- | --- |
| `/help/what-the-security-score-means` | What does a TriScout security score actually measure? |
| `/help/which-security-headers-to-send` | Which HTTP security headers should every site send? |
| `/help/reading-hsts-csp-findings` | How do I read the HSTS, CSP and X-Frame-Options findings? |
| `/help/run-a-scan-from-terminal` | How do I run a TriScout scan from the terminal? |
| `/help/what-you-may-scan` | Is TriScout safe to run, and what am I allowed to scan? |
| `/help/export-formats` | Which export formats does TriScout support? |

## Where each phrase is used

- **Title tag**: the main phrase, kept under 60 characters.
- **H1**: the page's own heading, not a keyword repeat.
- **First paragraph**: the phrase in natural language.
- **One subheading**: a related phrase, so the page covers the cluster without stuffing.

## Maintenance

1. Add or rename a page in `web_dashboard/content/seo.js`.
2. Run `npm run build:sitemap`.
3. Update the table above if the main phrase changed.
