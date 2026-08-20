import { Request, Response, NextFunction } from 'express';
/**
 * Lightweight in-memory rate limiting middleware.
 * Prevents brute-forcing sensitive endpoints (e.g. login, signup, password reset).
 */
export declare const rateLimiter: (options?: {
    windowMs?: number;
    maxAttempts?: number;
    message?: string;
}) => (req: Request, res: Response, next: NextFunction) => void;
//# sourceMappingURL=rateLimit.middleware.d.ts.map