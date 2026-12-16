import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { MongoClient as Client } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RateRule } from '../limiter.js';
import { ensureRateLimitIndexes, MongoRateLimiter } from './rate-limiter.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

const clock = { value: 1_000_000 };
const rule: RateRule = { name: 'lookup', limit: 10, windowSeconds: 60 };

let client: MongoClient;
let db: Db;
let limiter: MongoRateLimiter;

beforeAll(async () => {
  client = new Client(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  clock.value = 1_000_000;
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  await ensureRateLimitIndexes(db);
  limiter = new MongoRateLimiter(db, { now: () => new Date(clock.value) });
});

describe('rate limiting on MongoDB', () => {
  it('lets exactly `limit` of 50 concurrent attempts through', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => limiter.hit('alice', rule)));

    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => !r.allowed)).toHaveLength(40);
  });
  it('keeps users, rules and windows apart', async () => {
    for (let i = 0; i < 11; i += 1) await limiter.hit('alice', rule);

    expect((await limiter.hit('bob', rule)).allowed).toBe(true);
    expect((await limiter.hit('alice', { ...rule, name: 'transfers' })).allowed).toBe(true);
    clock.value += 60_000;
    expect((await limiter.hit('alice', rule)).allowed).toBe(true);
  });
  it('tells a refused caller when to come back', async () => {
    for (let i = 0; i < 10; i += 1) await limiter.hit('alice', rule);

    const refused = await limiter.hit('alice', rule);

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
  });
  it('creates the index that lets MongoDB delete old counters', async () => {
    const indexes = await db.collection('rate_limits').indexes();

    expect(indexes.some((i) => i.key['expiresAt'] === 1 && i.expireAfterSeconds === 0)).toBe(true);
  });
  it('keeps one document per user, rule and window however many attempts race', async () => {
    await Promise.all(Array.from({ length: 20 }, () => limiter.hit('alice', rule)));

    expect(await db.collection('rate_limits').countDocuments()).toBe(1);
  });
});
