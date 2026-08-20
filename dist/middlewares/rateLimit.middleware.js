"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rateLimiter = void 0;
const attemptsMap = new Map();
/**
 * Lightweight in-memory rate limiting middleware.
 * Prevents brute-forcing sensitive endpoints (e.g. login, signup, password reset).
 */
const rateLimiter = (options = {}) => {
    const windowMs = options.windowMs || 15 * 60 * 1000; // 15 minutes default
    const maxAttempts = options.maxAttempts || 10; // 10 attempts default
    const errorMessage = options.message || 'Too many requests from this IP. Please try again later.';
    return (req, res, next) => {
        const clientIp = req.headers['x-forwarded-for'] || req.ip || '127.0.0.1';
        const key = `${req.path}:${clientIp}`;
        const now = Date.now();
        const record = attemptsMap.get(key);
        if (!record || now > record.resetTime) {
            attemptsMap.set(key, {
                count: 1,
                resetTime: now + windowMs
            });
            return next();
        }
        if (record.count >= maxAttempts) {
            const retryAfterSeconds = Math.ceil((record.resetTime - now) / 1000);
            res.setHeader('Retry-After', retryAfterSeconds.toString());
            res.status(429).json({
                error: errorMessage,
                retryAfterSeconds
            });
            return;
        }
        record.count += 1;
        next();
    };
};
exports.rateLimiter = rateLimiter;
//# sourceMappingURL=rateLimit.middleware.js.map