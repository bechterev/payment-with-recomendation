import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryCounterStore } from './testing/in-memory-counters.js';
import { TestClock } from './testing/test-clock.js';
import { UsageLimiter, type Acquired, type UsageLimits } from './usage-limiter.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
let clock: TestClock;
let limiter: UsageLimiter;

const limits = (over: Partial<UsageLimits> = {}): UsageLimits => ({
  requestsPerMinute: 3,
  tokensPerDay: 12_000,
  reservePerRequest: 5000,
  ...over,
});
const make = (over: Partial<UsageLimits> = {}): UsageLimiter =>
  new UsageLimiter({ store: new InMemoryCounterStore(), clock, limits: limits(over) });
const denied = (r: Acquired): Extract<Acquired, { ok: false }> => {
  if (r.ok) throw new Error('expected a denial');
  return r;
};

beforeEach(() => {
  // Start exactly at a minute and day boundary so window arithmetic is easy to read.
  clock = new TestClock(Math.floor(1_700_000_000_000 / DAY) * DAY + 10 * MINUTE);
  limiter = make();
});

describe('requests per minute', () => {
  beforeEach(() => {
    limiter = make({ tokensPerDay: 10_000_000 });
  });

  it('allows the limit, then denies with the time left in the minute', async () => {
    for (let i = 0; i < 3; i += 1) expect((await limiter.acquire('alice')).ok).toBe(true);

    const result = denied(await limiter.acquire('alice'));

    expect(result.reason).toBe('rate_limited');
    expect(result.retryAfterSeconds).toBe(60);
  });
  it('reports the remaining seconds inside the minute', async () => {
    for (let i = 0; i < 3; i += 1) await limiter.acquire('alice');
    clock.advance(45_000);

    expect(denied(await limiter.acquire('alice')).retryAfterSeconds).toBe(15);
  });
  it('starts a fresh window in the next minute', async () => {
    for (let i = 0; i < 4; i += 1) await limiter.acquire('alice');
    clock.advance(MINUTE);

    expect((await limiter.acquire('alice')).ok).toBe(true);
  });
  it('counts every user separately', async () => {
    for (let i = 0; i < 3; i += 1) await limiter.acquire('alice');

    expect((await limiter.acquire('bob')).ok).toBe(true);
  });
  it('lets exactly the limit through under parallel requests', async () => {
    limiter = make({ requestsPerMinute: 10, tokensPerDay: 10_000_000 });

    const results = await Promise.all(Array.from({ length: 50 }, () => limiter.acquire('alice')));

    expect(results.filter((r) => r.ok)).toHaveLength(10);
  });
});

describe('tokens per day (reserved up front, settled afterwards)', () => {
  it('reserves the worst case for each request, so the budget cannot be overshot', async () => {
    limiter = make({ requestsPerMinute: 100 });

    expect((await limiter.acquire('alice')).ok).toBe(true);
    expect((await limiter.acquire('alice')).ok).toBe(true);
    const third = denied(await limiter.acquire('alice'));

    expect(third.reason).toBe('daily_budget');
    expect(third.retryAfterSeconds).toBe((DAY - 10 * MINUTE) / 1000);
  });
  it('gives back what the request did not use', async () => {
    limiter = make({ requestsPerMinute: 100 });
    const first = await limiter.acquire('alice');
    await limiter.acquire('alice');
    if (!first.ok) throw new Error('expected permit');

    await first.permit.settle(1000);

    expect((await limiter.acquire('alice')).ok).toBe(true);
  });
  it('charges extra when a request used more than the reserve', async () => {
    limiter = make({ requestsPerMinute: 100, tokensPerDay: 11_000 });
    const first = await limiter.acquire('alice');
    if (!first.ok) throw new Error('expected permit');

    await first.permit.settle(9000);

    expect(denied(await limiter.acquire('alice')).reason).toBe('daily_budget');
  });
  it('settles only once, however many times it is called', async () => {
    limiter = make({ requestsPerMinute: 100, tokensPerDay: 10_000 });
    const first = await limiter.acquire('alice');
    if (!first.ok) throw new Error('expected permit');

    await first.permit.settle(0);
    await first.permit.settle(0);
    await first.permit.settle(0);

    // 10_000 budget, nothing used: two full reserves fit; a double refund would have allowed more.
    expect((await limiter.acquire('alice')).ok).toBe(true);
    expect((await limiter.acquire('alice')).ok).toBe(true);
    expect((await limiter.acquire('alice')).ok).toBe(false);
  });
  it('starts a new budget the next UTC day', async () => {
    limiter = make({ requestsPerMinute: 100 });
    await limiter.acquire('alice');
    await limiter.acquire('alice');
    clock.advance(DAY);

    expect((await limiter.acquire('alice')).ok).toBe(true);
  });
  it('keeps budgets per user', async () => {
    limiter = make({ requestsPerMinute: 100 });
    await limiter.acquire('alice');
    await limiter.acquire('alice');

    expect((await limiter.acquire('bob')).ok).toBe(true);
  });
  it('never lets parallel requests reserve more than the daily budget', async () => {
    limiter = make({ requestsPerMinute: 1000, tokensPerDay: 20_000 });

    const results = await Promise.all(Array.from({ length: 30 }, () => limiter.acquire('alice')));

    expect(results.filter((r) => r.ok)).toHaveLength(4);
  });
  it('denies everything when one request alone could exceed the daily budget', async () => {
    limiter = make({ tokensPerDay: 4000, reservePerRequest: 5000 });

    expect(denied(await limiter.acquire('alice')).reason).toBe('daily_budget');
  });
  it('does not charge tokens to a request refused for rate', async () => {
    limiter = make({ requestsPerMinute: 1, tokensPerDay: 5000 });
    const first = await limiter.acquire('alice');
    if (!first.ok) throw new Error('expected permit');
    await first.permit.settle(0);
    for (let i = 0; i < 5; i += 1) await limiter.acquire('alice');
    clock.advance(MINUTE);

    expect((await limiter.acquire('alice')).ok).toBe(true);
  });
});
