import { describe, expect, it } from 'vitest';
import { assertRule } from '../../../shared/rate-limit/limiter.js';
import { RATE_RULES } from './rate-rules.js';

describe('RATE_RULES', () => {
  it('are all valid rules', () => {
    for (const rule of Object.values(RATE_RULES)) {
      expect(() => {
        assertRule(rule);
      }).not.toThrow();
    }
  });
  it('have distinct names: two routes sharing a name would silently share one budget', () => {
    const names = Object.values(RATE_RULES).map((r) => r.name);

    expect(new Set(names).size).toBe(names.length);
  });
});
