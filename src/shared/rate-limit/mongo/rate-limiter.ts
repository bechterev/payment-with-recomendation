import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { Clock } from '../../clock.js';
import {
  assertRule,
  retryAfter,
  windowOf,
  type RateDecision,
  type RateLimiter,
  type RateRule,
} from '../limiter.js';

const DUPLICATE_KEY = 11000;
/** Counters outlive their window a little, so a slow clock on another instance still finds them. */
const GRACE_MS = 60_000;
const ATTEMPTS = 3;

interface CounterDoc {
  readonly _id: string;
  count: number;
  readonly expiresAt: Date;
}

/** Counters shared by every instance of the service; MongoDB deletes them after their window. */
export const ensureRateLimitIndexes = async (db: Db): Promise<void> => {
  await db
    .collection<CounterDoc>('rate_limits')
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }, undefined);
};

/**
 * One atomic upsert-and-increment per attempt, so concurrent requests (also across instances) cannot
 * both slip under the limit. Two first hits of a window can race to create the document; the loser
 * gets a duplicate-key error and simply increments the winner's document.
 */
export class MongoRateLimiter implements RateLimiter {
  private readonly counters: Collection<CounterDoc>;

  constructor(
    db: Db,
    private readonly clock: Clock,
  ) {
    this.counters = db.collection<CounterDoc>('rate_limits');
  }

  async hit(subject: string, rule: RateRule): Promise<RateDecision> {
    assertRule(rule);
    const nowMs = this.clock.now().getTime();
    const { index, endsAtMs } = windowOf(nowMs, rule.windowSeconds);
    const id = JSON.stringify([rule.name, subject, index]);

    for (let attempt = 1; ; attempt += 1) {
      try {
        const doc = await this.counters.findOneAndUpdate(
          { _id: id },
          { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(endsAtMs + GRACE_MS) } },
          { upsert: true, returnDocument: 'after' },
        );
        if (doc === null) throw new Error('rate limit counter was not returned');
        return doc.count <= rule.limit
          ? { allowed: true, retryAfterSeconds: 0 }
          : { allowed: false, retryAfterSeconds: retryAfter(endsAtMs, nowMs) };
      } catch (error) {
        const duplicate = error instanceof MongoServerError && error.code === DUPLICATE_KEY;
        if (!duplicate || attempt >= ATTEMPTS) throw error;
      }
    }
  }
}
