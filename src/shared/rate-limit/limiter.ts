import type { Clock } from '../clock.js';

/** One budget: at most `limit` hits per `windowSeconds`, counted per subject (usually a user id). */
export interface RateRule {
  /** Names the budget. Letters, digits, `_` and `-`: it becomes part of a storage key. */
  readonly name: string;
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface RateDecision {
  readonly allowed: boolean;
  /** When refused: whole seconds until the budget refills (at least one). */
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  /** Counts one attempt for this subject and says whether it fits into the rule. */
  hit(subject: string, rule: RateRule): Promise<RateDecision>;
}

const NAME = /^[A-Za-z0-9_-]{1,32}$/;

/** A bad rule must fail loudly: a limit of zero or NaN would otherwise block everyone or no one. */
export const assertRule = (rule: RateRule): void => {
  if (!NAME.test(rule.name)) throw new Error('rate rule: invalid name');
  if (!Number.isSafeInteger(rule.limit) || rule.limit < 1)
    throw new Error('rate rule: invalid limit');
  if (!Number.isSafeInteger(rule.windowSeconds) || rule.windowSeconds < 1) {
    throw new Error('rate rule: invalid window');
  }
};

/**
 * Fixed windows aligned to the epoch: cheap and exactly countable with one atomic increment.
 * The price is that a caller can spend the budget at the end of one window and again at the start
 * of the next (up to twice the limit within a short span); acceptable for abuse protection.
 */
export const windowOf = (
  nowMs: number,
  windowSeconds: number,
): { index: number; endsAtMs: number } => {
  const windowMs = windowSeconds * 1000;
  const index = Math.floor(nowMs / windowMs);
  return { index, endsAtMs: (index + 1) * windowMs };
};

/** Inside a window `endsAtMs` is always later than `nowMs`, so this is at least one second. */
export const retryAfter = (endsAtMs: number, nowMs: number): number =>
  Math.ceil((endsAtMs - nowMs) / 1000);

/** The storage key of one subject's counter for one rule. JSON keeps name and subject unambiguous. */
export const counterKey = (rule: RateRule, subject: string): string =>
  JSON.stringify([rule.name, subject]);

/** For tests and single-process use. State is lost on restart and not shared between instances. */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly counters = new Map<string, { index: number; count: number }>();

  constructor(private readonly clock: Clock) {}

  hit(subject: string, rule: RateRule): Promise<RateDecision> {
    try {
      assertRule(rule);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('invalid rate rule'));
    }
    const nowMs = this.clock.now().getTime();
    const { index, endsAtMs } = windowOf(nowMs, rule.windowSeconds);
    const key = counterKey(rule, subject);
    const current = this.counters.get(key);
    // One entry per key, replaced when its window is over: memory stays bounded by the key count.
    const count = (current?.index === index ? current.count : 0) + 1;
    this.counters.set(key, { index, count });
    return Promise.resolve(
      count <= rule.limit
        ? { allowed: true, retryAfterSeconds: 0 }
        : { allowed: false, retryAfterSeconds: retryAfter(endsAtMs, nowMs) },
    );
  }
}
