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

const today = new Date().toISOString().slice(0, 10);
const ORIGIN = SEO.SITE.origin;

// /profile is noindex, so it is deliberately left out of the sitemap.
const SKIP = new Set(['/profile']);

const entries = [];
for (const [route, meta] of Object.entries(SEO.PAGES)) {
    if (SKIP.has(route)) continue;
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
        <lastmod>${today}</lastmod>
        <changefreq>${e.changefreq}</changefreq>
        <priority>${e.priority}</priority>
    </url>`).join('\n')}
</urlset>
`;

const out = path.join(__dirname, '..', 'public', 'sitemap.xml');
fs.writeFileSync(out, xml);
console.log(`sitemap: ${entries.length} URLs written to ${out}`);
