import type { Clock } from '../../shared/clock.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Counters with atomic conditional increments. Mongo in production, a Map in tests. */
export interface CounterStore {
  /**
   * Adds `amount` to the counter only if the result stays within `max`. Atomic: parallel callers can
   * never push the counter past `max`. The counter may be deleted after `expiresAt`.
   */
  addIfWithin(key: string, amount: number, max: number, expiresAt: Date): Promise<boolean>;
  /** Unconditional adjustment (may be negative), used to settle a reservation. */
  add(key: string, delta: number, expiresAt: Date): Promise<void>;
}

export interface UsageLimits {
  readonly requestsPerMinute: number;
  readonly tokensPerDay: number;
  /** Worst case of one request, reserved up front (the agent's whole-request token budget). */
  readonly reservePerRequest: number;
}

export interface Permit {
  /** Replaces the reservation by what the request really used. Only the first call has an effect. */
  settle(actualTokens: number): Promise<void>;
}

export type Acquired =
  | { readonly ok: true; readonly permit: Permit }
  | {
      readonly ok: false;
      readonly reason: 'rate_limited' | 'daily_budget';
      readonly retryAfterSeconds: number;
    };

export interface UsageLimiterDeps {
  readonly store: CounterStore;
  readonly clock: Clock;
  readonly limits: UsageLimits;
}

/**
 * Per-user guard against runaway cost. The per-request token budget stops one bad request; this stops
 * one user (or one bug in a client) from sending many. Tokens are RESERVED before the model runs
 * (conditional atomic increment), then settled with the real usage, so concurrent requests cannot
 * overshoot the daily budget.
 */
export class UsageLimiter {
  constructor(private readonly deps: UsageLimiterDeps) {}

  async acquire(userId: string): Promise<Acquired> {
    const { store, limits } = this.deps;
    const now = this.deps.clock.now().getTime();
    const minute = Math.floor(now / MINUTE_MS);
    const day = Math.floor(now / DAY_MS);
    const minuteEnd = (minute + 1) * MINUTE_MS;
    const dayEnd = (day + 1) * DAY_MS;
    // Keep counters a little past their window so late settlements still find them.
    const minuteKey = `rpm:${userId}:${String(minute)}`;
    const dayKey = `tpd:${userId}:${String(day)}`;
    const minuteExpiry = new Date(minuteEnd + MINUTE_MS);
    const dayExpiry = new Date(dayEnd + DAY_MS);

    if (!(await store.addIfWithin(minuteKey, 1, limits.requestsPerMinute, minuteExpiry))) {
      return {
        ok: false,
        reason: 'rate_limited',
        retryAfterSeconds: Math.ceil((minuteEnd - now) / 1000),
      };
    }
    const reserve = limits.reservePerRequest;
    const reserved =
      reserve <= limits.tokensPerDay &&
      (await store.addIfWithin(dayKey, reserve, limits.tokensPerDay, dayExpiry));
    if (!reserved) {
      return {
        ok: false,
        reason: 'daily_budget',
        retryAfterSeconds: Math.ceil((dayEnd - now) / 1000),
      };
    }

    let settled = false;
    return {
      ok: true,
      permit: {
        settle: async (actualTokens) => {
          if (settled) return;
          settled = true;
          await store.add(dayKey, Math.max(0, Math.round(actualTokens)) - reserve, dayExpiry);
        },
      },
    };
  }
}
