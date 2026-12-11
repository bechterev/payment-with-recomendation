import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import { HistoryService } from '../history-service.js';
import type { HistoryCursor } from '../ports.js';
import { MongoAccountRepository } from './account-repository.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { MongoTransferHistoryRepository } from './history-repository.js';
import { ensureIndexes } from './indexes.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: Collections;
let service: HistoryService;

const addTransfer = async (id: string, from: string, to: string, atMs: number): Promise<void> => {
  await c.transfers.insertOne({
    _id: id,
    ownerId: 'x',
    fromAccountId: from,
    toAccountId: to,
    amount: 25n,
    currency: 'EUR',
    status: 'completed',
    createdAt: new Date(atMs),
  });
};

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  c = collectionsOf(db);
  await ensureIndexes(db);
  await c.accounts.insertMany([
    {
      _id: 'wa',
      ownerId: 'alice',
      kind: 'wallet',
      currency: 'EUR',
      balance: 0n,
      createdAt: new Date(0),
    },
    {
      _id: 'wb',
      ownerId: 'bob',
      kind: 'wallet',
      currency: 'EUR',
      balance: 0n,
      createdAt: new Date(0),
    },
    {
      _id: 'wc',
      ownerId: 'carol',
      kind: 'wallet',
      currency: 'EUR',
      balance: 0n,
      createdAt: new Date(0),
    },
  ]);
  service = new HistoryService({
    accounts: new MongoAccountRepository(db),
    history: new MongoTransferHistoryRepository(db),
  });
});
afterEach(async () => {
  await db.dropDatabase();
});

describe('transfer history on MongoDB', () => {
  it('returns both directions, newest first, without other accounts’ transfers', async () => {
    await addTransfer('t1', 'wa', 'wb', 1000);
    await addTransfer('t2', 'wb', 'wa', 2000);
    await addTransfer('t3', 'wb', 'wc', 3000);

    const page = await service.list('alice', 'wa', { limit: 10 });

    expect(page.items.map((i) => [i.transferId, i.direction])).toEqual([
      ['t2', 'in'],
      ['t1', 'out'],
    ]);
    expect(page.items[0]?.amount).toEqual(money(25n, 'EUR'));
  });
  it('walks every transfer exactly once across pages that split a timestamp tie', async () => {
    await addTransfer('t1', 'wa', 'wb', 1000);
    await addTransfer('t2', 'wb', 'wa', 2000);
    await addTransfer('t3', 'wa', 'wb', 3000);
    await addTransfer('t4', 'wa', 'wb', 3000);
    await addTransfer('t5', 'wb', 'wa', 3000);

    const seen: string[] = [];
    let before: HistoryCursor | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.list('alice', 'wa', { limit: 2, before });
      seen.push(...page.items.map((i) => i.transferId));
      before = page.next;
      if (!before) break;
    }

    expect(seen).toEqual(['t5', 't4', 't3', 't2', 't1']);
  });
  it('uses an index for both sides of the query (no collection scan)', async () => {
    for (let i = 0; i < 50; i += 1) await addTransfer(`t${String(i)}`, 'wa', 'wb', i);

    // The client decodes int64 as bigint, which JSON.stringify cannot serialise.
    const plan = JSON.stringify(
      await c.transfers
        .find({ $or: [{ fromAccountId: 'wa' }, { toAccountId: 'wa' }] })
        .sort({ createdAt: -1, _id: -1 })
        .limit(20)
        .explain(),
      (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
    );

    expect(plan).toContain('IXSCAN');
    expect(plan).not.toContain('COLLSCAN');
  });
});
