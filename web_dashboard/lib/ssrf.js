/* ============================================================================
   SSRF guardrails, in one place.
   Both the passive scanner and the deep (active) scanner import this, so a fix
   to the address filter lands everywhere instead of in one copy.
   ============================================================================ */
const dns = require('dns');
const http = require('http');
const https = require('https');

const isPrivateIp = (ipStr) => {
    let cleanIp = String(ipStr || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (cleanIp.startsWith('::ffff:')) cleanIp = cleanIp.substring(7);
    if (
        cleanIp === '::1' ||
        cleanIp === '::' ||
        cleanIp === '0.0.0.0' ||
        cleanIp.startsWith('0.') ||
        cleanIp.startsWith('127.') ||
        cleanIp.startsWith('10.') ||
        cleanIp.startsWith('192.168.') ||
        cleanIp.startsWith('169.254.')
    ) {
        return true;
    }
    if (cleanIp.startsWith('172.')) {
        const second = parseInt(cleanIp.split('.')[1], 10);
        if (second >= 16 && second <= 31) return true;
    }
    if (cleanIp.startsWith('100.')) {
        const second = parseInt(cleanIp.split('.')[1], 10);
        if (second >= 64 && second <= 127) return true;
    }
    return cleanIp.startsWith('fc') || cleanIp.startsWith('fd') || /^fe[89ab]/i.test(cleanIp);
};

const safeLookup = (hostname, options, callback) => {
    dns.lookup(hostname, options, (err, address, family) => {
        if (err) return callback(err);
        const addresses = Array.isArray(address) ? address : [{ address, family }];
        for (const addrObj of addresses) {
            const ipStr = addrObj.address;
            if (ipStr && isPrivateIp(ipStr)) {
                return callback(new Error(`DNS Rebinding blocked: ${hostname} resolved to private IP`));
            }
        }
        callback(null, address, family);
    });
};

const safeHttpAgent = new http.Agent({ lookup: safeLookup });
const safeHttpsAgent = new https.Agent({ lookup: safeLookup });

// Resolves a target and refuses anything that is not a public address.
// Returns the parsed URL, or throws with a message safe to show the operator.
async function assertPublicTarget(rawTarget) {
    const raw = String(rawTarget == null ? '' : rawTarget).trim();
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
    if (scheme && !/^https?$/i.test(scheme[1])) {
        throw new Error('Only http and https targets are supported.');
    }
    let url;
    try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch (e) {
        throw new Error('That does not look like a web address. Try example.com or https://example.com.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('Only http and https targets are supported.');
    }
    if (!url.hostname) throw new Error('Missing host name.');

    let resolved;
    try {
        resolved = await dns.promises.lookup(url.hostname, { all: true });
    } catch (e) {
        throw new Error('Could not resolve that host name.');
    }
    if (!resolved.length) throw new Error('Could not resolve that host name.');
    if (resolved.some((r) => isPrivateIp(r.address))) {
        throw new Error('Guardrail: scanning private, loopback or internal addresses is not allowed.');
    }
    return { url, ips: resolved.map((r) => r.address) };
}

module.exports = { isPrivateIp, safeLookup, safeHttpAgent, safeHttpsAgent, assertPublicTarget };
