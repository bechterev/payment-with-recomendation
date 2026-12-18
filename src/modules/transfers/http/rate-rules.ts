import type { RateRule } from '../../../shared/rate-limit/limiter.js';

/**
 * How often one signed-in user may call the routes that either move money or reveal who owns a number.
 * Per user and per minute. Reads of the user's own data are not limited here.
 */
export const RATE_RULES = {
  /** Confirmation of payee: also the cheapest way to probe which account numbers exist. */
  lookup: { name: 'lookup', limit: 20, windowSeconds: 60 },
  transfer: { name: 'transfer', limit: 30, windowSeconds: 60 },
  refund: { name: 'refund', limit: 30, windowSeconds: 60 },
  reversal: { name: 'reversal', limit: 30, windowSeconds: 60 },
  profile: { name: 'profile', limit: 10, windowSeconds: 60 },
  kyc: { name: 'kyc', limit: 30, windowSeconds: 60 },
  risk: { name: 'risk', limit: 60, windowSeconds: 60 },
} as const satisfies Record<string, RateRule>;
