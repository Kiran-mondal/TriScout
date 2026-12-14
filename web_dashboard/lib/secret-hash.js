/* ============================================================================
   Salted hashing for stored secrets
   ----------------------------------------------------------------------------
   Passwords and usernames are stored as a salted scrypt hash:

       <16-byte salt hex>:<64-byte derived key hex>

   scrypt is memory-hard, so a leaked table is expensive to attack even for a
   weak password, and the per-record salt means two users with the same secret
   produce different hashes — no rainbow table, no "is this person in the leak
   too" by comparing digests.

   A salted hash is deliberately NOT deterministic, so it cannot be used to look
   a record up. Auth needs a second, deterministic value for that: a blind index
   (HMAC-SHA256 with a server-side pepper). It reveals nothing without the
   pepper, and it is what the UNIQUE index and the login query match on.
   ============================================================================ */
const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

function hashSecret(value) {
    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const derived = crypto.scryptSync(String(value), salt, SCRYPT_KEYLEN).toString('hex');
    return `${salt}:${derived}`;
}

function verifySecret(value, stored) {
    if (typeof stored !== 'string' || !stored.includes(':')) return Promise.resolve(false);
    const [salt, key] = stored.split(':');
    const expected = Buffer.from(key, 'hex');
    if (!salt || !expected.length) return Promise.resolve(false);

    return new Promise((resolve, reject) => {
        crypto.scrypt(String(value), salt, SCRYPT_KEYLEN, (err, derived) => {
            if (err) return reject(err);
            if (expected.length !== derived.length) return resolve(false);
            resolve(crypto.timingSafeEqual(expected, derived));
        });
    });
}

// Deterministic, peppered lookup value. Same input + same pepper = same index,
// which is what makes an exact-match query possible without storing the value.
function blindIndex(value, pepper) {
    if (!pepper) throw new Error('blindIndex needs a server-side pepper');
    return crypto
        .createHmac('sha256', pepper)
        .update(String(value).trim().toLowerCase())
        .digest('hex');
}

module.exports = { hashSecret, verifySecret, blindIndex };
