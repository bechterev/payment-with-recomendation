import type { CounterStore } from '../usage-limiter.js';

/** Test double: expiry is not needed because window ids are part of the key. */
export class InMemoryCounterStore implements CounterStore {
  private readonly values = new Map<string, number>();

  addIfWithin(key: string, amount: number, max: number): Promise<boolean> {
    const current = this.values.get(key) ?? 0;
    if (current + amount > max) return Promise.resolve(false);
    this.values.set(key, current + amount);
    return Promise.resolve(true);
  }
  add(key: string, delta: number): Promise<void> {
    this.values.set(key, (this.values.get(key) ?? 0) + delta);
    return Promise.resolve();
  }
  value(key: string): number {
    return this.values.get(key) ?? 0;
  }
}
