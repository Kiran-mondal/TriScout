#!/usr/bin/env node
/**
 * Submits the site's URLs to IndexNow (Bing, Yandex and others). Google does not
 * use IndexNow — for Google it is the sitemap in Search Console.
 *
 *   npm run indexnow                 submit every URL in the sitemap
 *   npm run indexnow -- /help /cli   submit only these paths
 *
 * The key lives in public/<key>.txt, which must be reachable at
 * https://<host>/<key>.txt before the API will accept a submission.
 */
const fs = require('fs');
const path = require('path');
const SEO = require('../web_dashboard/content/seo.js');

const ORIGIN = SEO.SITE.origin;
const HOST = new URL(ORIGIN).host;

function readKey() {
    const publicDir = path.join(__dirname, '..', 'public');
    const candidates = fs.readdirSync(publicDir).filter((f) => /^[a-f0-9]{32}\.txt$/.test(f));
    if (candidates.length !== 1) {
        throw new Error(`expected exactly one IndexNow key file in public/, found ${candidates.length}`);
    }
    const file = candidates[0];
    const key = fs.readFileSync(path.join(publicDir, file), 'utf8').trim();
    if (key + '.txt' !== file) {
        throw new Error(`key file ${file} does not contain its own key`);
    }
    return key;
}

function sitemapUrls() {
    const xml = fs.readFileSync(path.join(__dirname, '..', 'public', 'sitemap.xml'), 'utf8');
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

async function main() {
    const args = process.argv.slice(2).filter((a) => a.startsWith('/'));
    const urls = args.length ? args.map((p) => ORIGIN + p) : sitemapUrls();
    const key = readKey();

    const res = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
            host: HOST,
            key,
            keyLocation: `${ORIGIN}/${key}.txt`,
            urlList: urls
        })
    });

    console.log(`IndexNow: submitted ${urls.length} URL(s) -> HTTP ${res.status}`);
    if (!res.ok) {
        console.error(await res.text());
        process.exitCode = 1;
    }
}

main().catch((err) => {
    console.error('IndexNow failed:', err.message);
    process.exitCode = 1;
});
