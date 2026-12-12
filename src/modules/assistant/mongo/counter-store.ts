import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { CounterStore } from '../usage-limiter.js';
import { assistantCollectionsOf, type CounterDoc } from './collections.js';

const DUPLICATE_KEY = 11000;

export class MongoCounterStore implements CounterStore {
  private readonly counters: Collection<CounterDoc>;

  constructor(db: Db) {
    this.counters = assistantCollectionsOf(db).counters;
  }

  /**
   * One atomic statement: increment only if the counter is low enough. If the document exists but is
   * too high the filter does not match, the upsert tries to insert the same _id and fails with a
   * duplicate-key error, which is exactly "denied". A missing document is created with the amount.
   */
  async addIfWithin(key: string, amount: number, max: number, expiresAt: Date): Promise<boolean> {
    if (amount > max) return false;
    try {
      const result = await this.counters.updateOne(
        { _id: key, value: { $lte: max - amount } },
        { $inc: { value: amount }, $setOnInsert: { expiresAt } },
        { upsert: true },
      );
      return result.matchedCount === 1 || result.upsertedCount === 1;
    } catch (error) {
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) return false;
      throw error;
    }
  }

  async add(key: string, delta: number, expiresAt: Date): Promise<void> {
    await this.counters.updateOne(
      { _id: key },
      { $inc: { value: delta }, $setOnInsert: { expiresAt } },
      { upsert: true },
    );
  }
}
