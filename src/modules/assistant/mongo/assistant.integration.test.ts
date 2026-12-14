import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import { createMongoClient } from '../../transfers/index.js';
import type { Draft } from '../drafts.js';
import { UsageLimiter } from '../usage-limiter.js';
import { TestClock } from '../testing/test-clock.js';
import { assistantCollectionsOf, type AssistantCollections } from './collections.js';
import { MongoCounterStore } from './counter-store.js';
import { MongoDraftStore } from './draft-store.js';
import { ensureAssistantIndexes } from './indexes.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: AssistantCollections;
let counters: MongoCounterStore;
let drafts: MongoDraftStore;

const FUTURE = new Date(4_000_000_000_000);
const draft = (id: string): Draft => ({
  id,
  userId: 'alice',
  fromAccountId: 'wa',
  toAccountId: 'wb',
  toAccountNumber: '999999999951',
  amount: money(123_456_789_012n, 'EUR'),
  createdAt: new Date(1000),
  expiresAt: new Date(2000),
  status: 'pending',
});

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  c = assistantCollectionsOf(db);
  await ensureAssistantIndexes(db);
  counters = new MongoCounterStore(db);
  drafts = new MongoDraftStore(db);
});
afterEach(async () => {
  await db.dropDatabase();
});

describe('MongoDraftStore', () => {
  it('stores and returns a draft with its int64 amount intact', async () => {
    await drafts.insert(draft('d1'));

    expect(await drafts.get('d1')).toEqual(draft('d1'));
    expect(await drafts.get('nope')).toBeUndefined();
  });
  it('marks a draft confirmed and remembers the transfer, idempotently', async () => {
    await drafts.insert(draft('d1'));

    await drafts.markConfirmed('d1', 't1');
    await drafts.markConfirmed('d1', 't1');

    expect(await drafts.get('d1')).toMatchObject({ status: 'confirmed', transferId: 't1' });
  });
  it('schedules deletion long after expiry and has TTL indexes', async () => {
    await drafts.insert(draft('d1'));

    const doc = await c.drafts.findOne({ _id: 'd1' });
    const indexes = [...(await c.drafts.indexes()), ...(await c.counters.indexes())];

    expect(doc?.purgeAt.getTime()).toBeGreaterThan(doc?.expiresAt.getTime() ?? Infinity);
    expect(
      indexes
        .filter((i) => i.expireAfterSeconds === 0)
        .map((i) => Object.keys(i.key)[0])
        .sort(),
    ).toEqual(['expiresAt', 'purgeAt']);
  });
});

describe('MongoCounterStore', () => {
  it('adds up to the maximum and refuses beyond it', async () => {
    expect(await counters.addIfWithin('k', 3, 5, FUTURE)).toBe(true);
    expect(await counters.addIfWithin('k', 2, 5, FUTURE)).toBe(true);
    expect(await counters.addIfWithin('k', 1, 5, FUTURE)).toBe(false);
    expect((await c.counters.findOne({ _id: 'k' }))?.value).toBe(5);
  });
  it('does not create a counter for an amount that can never fit', async () => {
    expect(await counters.addIfWithin('k', 6, 5, FUTURE)).toBe(false);
    expect(await c.counters.countDocuments()).toBe(0);
  });
  it('lets exactly the maximum through under 60 parallel requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 60 }, () => counters.addIfWithin('k', 1, 10, FUTURE)),
    );

    expect(results.filter(Boolean)).toHaveLength(10);
    expect((await c.counters.findOne({ _id: 'k' }))?.value).toBe(10);
  });
  it('settles with a negative adjustment', async () => {
    await counters.addIfWithin('k', 5000, 12_000, FUTURE);
    await counters.add('k', -4000, FUTURE);

    expect((await c.counters.findOne({ _id: 'k' }))?.value).toBe(1000);
  });
  it('enforces the per-minute and daily limits end to end through the limiter', async () => {
    const limiter = new UsageLimiter({
      store: counters,
      clock: new TestClock(1_700_000_000_000),
      limits: { requestsPerMinute: 5, tokensPerDay: 12_000, reservePerRequest: 5000 },
    });

    const results = await Promise.all(Array.from({ length: 20 }, () => limiter.acquire('alice')));

    expect(results.filter((r) => r.ok)).toHaveLength(2);
  });
});
