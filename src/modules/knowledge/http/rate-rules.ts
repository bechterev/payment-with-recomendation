import type { RateRule } from '../../../shared/rate-limit/limiter.js';

/** Every search costs one call to the embedding provider. Per operator and minute. */
export const DOCS_RATE_RULE = {
  name: 'docs',
  limit: 30,
  windowSeconds: 60,
} as const satisfies RateRule;
