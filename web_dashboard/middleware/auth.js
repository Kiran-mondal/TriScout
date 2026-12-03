const jwt = require('jsonwebtoken');
const crypto = require('crypto');
require('dotenv').config();

function getEnv(key) {
    if (typeof key !== 'string' || !key.trim()) return undefined;
    const target = key.trim();
    if (Object.prototype.hasOwnProperty.call(process.env, target) && process.env[target] !== undefined) {
        return String(process.env[target]).trim();
    }
    const foundKey = Object.keys(process.env).find((k) => k.trim() === target);
    return foundKey && process.env[foundKey] !== undefined
        ? String(process.env[foundKey]).trim()
        : undefined;
}

const isProduction =
    getEnv('VERCEL_ENV') === 'production' ||
    getEnv('NODE_ENV') === 'production';

const configuredSecret = getEnv('JWT_SECRET');

if (isProduction) {
    if (!configuredSecret || configuredSecret.length < 32) {
        throw new Error(
            '[SECURITY FATAL] JWT_SECRET must be set and at least 32 characters long in production.'
        );
    }
} else if (!configuredSecret || configuredSecret.length < 32) {
    console.warn(
        '[SECURITY WARN] Using ephemeral dev JWT_SECRET. Set a 32+ character JWT_SECRET in production.'
    );
}

// Never derive JWT_SECRET from DATABASE_URL
const JWT_SECRET =
    configuredSecret && configuredSecret.length >= 32
        ? configuredSecret
        : crypto.randomBytes(32).toString('hex');

const MAX_TOKEN_LENGTH = 2048;
const VERIFY_OPTS = Object.freeze({
    algorithms: ['HS256'],
    maxAge: '2h'
});

function isPlausibleJwt(token) {
    if (typeof token !== 'string') return false;
    if (token.length < 20 || token.length > MAX_TOKEN_LENGTH) return false;
    const parts = token.split('.');
    return parts.length === 3 && parts.every((p) => p.length > 0);
}

function isValidPayload(decoded) {
    return (
        Boolean(decoded) &&
        typeof decoded === 'object' &&
        typeof decoded.user === 'string' &&
        decoded.user.trim().length > 0 &&
        decoded.user.length <= 100
    );
}

function signAuthToken(payload, expiresIn = '2h') {
    if (!payload || typeof payload.user !== 'string' || !payload.user.trim()) {
        throw new Error('Cannot sign auth token without a valid user.');
    }
    return jwt.sign(payload, JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn,
        jwtid: crypto.randomUUID()
    });
}

function requireHTTPAuth(req, res, next) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const authHeader = req.headers && req.headers['authorization'];
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="TriScout"');
        return res.status(401).json({
            success: false,
            error: 'Access Denied: Missing secure pipeline token.'
        });
    }

    const token = authHeader.slice(7).trim();
    if (!isPlausibleJwt(token)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="TriScout", error="invalid_token"');
        return res.status(401).json({
            success: false,
            error: 'Access Denied: Malformed authorization token.'
        });
    }

    jwt.verify(token, JWT_SECRET, VERIFY_OPTS, (err, decoded) => {
        if (err || !isValidPayload(decoded)) {
            res.setHeader('WWW-Authenticate', 'Bearer realm="TriScout", error="invalid_token"');
            return res.status(403).json({
                success: false,
                error: 'Session expired or token invalid.'
            });
        }

        req.user = {
            user: decoded.user.trim(),
            email: typeof decoded.email === 'string' ? decoded.email : undefined,
            avatar: typeof decoded.avatar === 'string' ? decoded.avatar : undefined,
            provider: typeof decoded.provider === 'string' ? decoded.provider : 'local'
        };
        next();
    });
}

function verifyWSToken(token) {
    if (!isPlausibleJwt(token)) return null;
    try {
        const decoded = jwt.verify(token, JWT_SECRET, VERIFY_OPTS);
        return isValidPayload(decoded) ? decoded : null;
    } catch (err) {
        return null;
    }
}

module.exports = {
    requireHTTPAuth,
    verifyWSToken,
    signAuthToken,
    JWT_SECRET,
    getEnv
};
                              
