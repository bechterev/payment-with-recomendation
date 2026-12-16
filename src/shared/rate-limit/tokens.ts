/** Injection token for the RateLimiter (Mongo in production, in-memory in tests). */
export const RATE_LIMITER = Symbol('RATE_LIMITER');
