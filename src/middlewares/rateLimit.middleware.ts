import { Request, Response, NextFunction } from 'express';

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const attemptsMap = new Map<string, RateLimitRecord>();

/**
 * Lightweight in-memory rate limiting middleware.
 * Prevents brute-forcing sensitive endpoints (e.g. login, signup, password reset).
 */
export const rateLimiter = (options: { windowMs?: number; maxAttempts?: number; message?: string } = {}) => {
  const windowMs = options.windowMs || 15 * 60 * 1000; // 15 minutes default
  const maxAttempts = options.maxAttempts || 10; // 10 attempts default
  const errorMessage = options.message || 'Too many requests from this IP. Please try again later.';

  return (req: Request, res: Response, next: NextFunction): void => {
    const clientIp = (req.headers['x-forwarded-for'] as string) || req.ip || '127.0.0.1';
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
