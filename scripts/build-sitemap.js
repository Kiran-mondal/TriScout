#!/usr/bin/env node
/**
 * Regenerates public/sitemap.xml from the route metadata in
 * web_dashboard/content/seo.js, so the sitemap can never list a page that no
 * longer exists (or miss a help article).
 *
 *   npm run build:sitemap
 */
const fs = require('fs');
const path = require('path');
const SEO = require('../web_dashboard/content/seo.js');

// No lastmod. It was stamped with today's date, which made the output differ on
// every day except the one it was committed - so any check that regenerated and
// diffed it could never pass. It is an optional element, and a wrong date is
// worse than none: crawlers use it to decide whether to re-fetch.
const ORIGIN = SEO.SITE.origin;

// Left out of the sitemap:
//   /profile              noindex
//   authOnly routes       need a session, so a crawler only ever reaches the
//                         sign-in redirect and records a soft 404
const SKIP = new Set(['/profile']);

const entries = [];
for (const [route, meta] of Object.entries(SEO.PAGES)) {
    if (SKIP.has(route)) continue;
    if (meta.authOnly) continue;
    if (String(meta.robots || '').includes('noindex')) continue;
    entries.push({
        loc: ORIGIN + (route === '/' ? '/' : route),
        priority: route === '/' ? '1.0' : (route === '/help' ? '0.8' : '0.7'),
        changefreq: route === '/' ? 'daily' : (route === '/help' ? 'weekly' : 'monthly')
    });
}
for (const article of SEO.HELP_ARTICLES) {
    entries.push({
        loc: ORIGIN + SEO.helpPath(article.slug),
        priority: '0.6',
        changefreq: 'monthly'
    });
}

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map((e) => `    <url>
        <loc>${e.loc}</loc>
        <changefreq>${e.changefreq}</changefreq>
        <priority>${e.priority}</priority>
    </url>`).join('\n')}
</urlset>
`;

const out = path.join(__dirname, '..', 'public', 'sitemap.xml');
fs.writeFileSync(out, xml);
console.log(`sitemap: ${entries.length} URLs written to ${out}`);
