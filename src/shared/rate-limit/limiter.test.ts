import { describe, expect, it } from 'vitest';
import type { Clock } from '../clock.js';
import { assertRule, InMemoryRateLimiter, windowOf, type RateRule } from './limiter.js';

const clockAt = (ms: { value: number }): Clock => ({ now: () => new Date(ms.value) });
const rule: RateRule = { name: 'lookup', limit: 3, windowSeconds: 60 };

describe('windowOf', () => {
  it('puts every instant of a window into the same slot and the next instant into the next', () => {
    expect(windowOf(0, 60)).toEqual({ index: 0, endsAtMs: 60_000 });
    expect(windowOf(59_999, 60)).toEqual({ index: 0, endsAtMs: 60_000 });
    expect(windowOf(60_000, 60)).toEqual({ index: 1, endsAtMs: 120_000 });
  });
});

describe('assertRule', () => {
  it.each([
    ['a zero limit', { name: 'x', limit: 0, windowSeconds: 60 }],
    ['a fractional limit', { name: 'x', limit: 1.5, windowSeconds: 60 }],
    ['a zero window', { name: 'x', limit: 1, windowSeconds: 0 }],
    ['a negative window', { name: 'x', limit: 1, windowSeconds: -5 }],
    ['an empty name', { name: '', limit: 1, windowSeconds: 60 }],
    ['a name with a separator', { name: 'a:b', limit: 1, windowSeconds: 60 }],
  ])('rejects %s', (_label, bad) => {
    expect(() => {
      assertRule(bad);
    }).toThrow();
  });
  it('accepts a sensible rule', () => {
    expect(() => {
      assertRule(rule);
    }).not.toThrow();
  });
});

describe('InMemoryRateLimiter', () => {
  it('allows exactly `limit` hits in a window and refuses the next one', async () => {
    const t = { value: 1_000 };
    const limiter = new InMemoryRateLimiter(clockAt(t));

    const results = [];
    for (let i = 0; i < 5; i += 1) results.push((await limiter.hit('alice', rule)).allowed);

    expect(results).toEqual([true, true, true, false, false]);
  });
  it('tells a refused caller how long to wait, never less than one second', async () => {
    const t = { value: 10_000 };
    const limiter = new InMemoryRateLimiter(clockAt(t));
    for (let i = 0; i < 3; i += 1) await limiter.hit('alice', rule);

    expect(await limiter.hit('alice', rule)).toEqual({ allowed: false, retryAfterSeconds: 50 });
    t.value = 59_900;
    expect(await limiter.hit('alice', rule)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });
  it('starts a fresh count in the next window', async () => {
    const t = { value: 1_000 };
    const limiter = new InMemoryRateLimiter(clockAt(t));
    for (let i = 0; i < 4; i += 1) await limiter.hit('alice', rule);

    t.value = 60_000;

    expect((await limiter.hit('alice', rule)).allowed).toBe(true);
  });
  it('keeps users apart', async () => {
    const limiter = new InMemoryRateLimiter(clockAt({ value: 1_000 }));
    for (let i = 0; i < 4; i += 1) await limiter.hit('alice', rule);

    expect((await limiter.hit('bob', rule)).allowed).toBe(true);
  });
  it('keeps rules apart: using up one budget does not touch another', async () => {
    const limiter = new InMemoryRateLimiter(clockAt({ value: 1_000 }));
    for (let i = 0; i < 4; i += 1) await limiter.hit('alice', rule);

    expect((await limiter.hit('alice', { ...rule, name: 'transfers' })).allowed).toBe(true);
  });
  it('does not mix up a name and a subject that concatenate to the same text', async () => {
    const limiter = new InMemoryRateLimiter(clockAt({ value: 1_000 }));
    const a: RateRule = { name: 'ab', limit: 1, windowSeconds: 60 };
    const b: RateRule = { name: 'a', limit: 1, windowSeconds: 60 };
    await limiter.hit('c', a);

    expect((await limiter.hit('bc', b)).allowed).toBe(true);
  });
  it('refuses an invalid rule instead of silently allowing everything', async () => {
    const limiter = new InMemoryRateLimiter(clockAt({ value: 0 }));

    await expect(
      limiter.hit('alice', { name: 'x', limit: 0, windowSeconds: 60 }),
    ).rejects.toThrow();
  });
});
