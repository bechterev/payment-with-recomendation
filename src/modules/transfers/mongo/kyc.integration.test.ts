import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import { InsufficientFundsError } from '../../ledger/index.js';
import { KycLimitError, KycService } from '../kyc.js';
import type { KycPolicy } from '../ports.js';
import { TransferService } from '../transfer-service.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';
import { MongoUnitOfWork } from './unit-of-work.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

const policy: KycPolicy = {
  none: { perTransferMinor: 0n, dailySendMinor: 0n },
  basic: { perTransferMinor: 500n, dailySendMinor: 800n },
  full: {},
};
const now = { value: Date.parse('2026-01-01T12:00:00.000Z') };
const clock = { now: () => new Date(now.value) };

let client: MongoClient;
let db: Db;
let c: Collections;
let transfers: TransferService;
let kyc: KycService;
let keys = 0;

const balance = async (id: string): Promise<bigint> =>
  (await c.accounts.findOne({ _id: id }))?.balance ?? 0n;
const pay = (cents: bigint): ReturnType<TransferService['execute']> =>
  transfers.execute({
    ownerId: 'alice',
    idempotencyKey: `k-${String((keys += 1))}`,
    fromAccountId: 'acc-alice',
    toAccountId: 'acc-bob',
    amount: money(cents, 'EUR'),
  });
const level = (userId: string, to: 'none' | 'basic' | 'full'): Promise<unknown> =>
  kyc.set({ operatorId: 'ops-1', userId, level: to });

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  now.value = Date.parse('2026-01-01T12:00:00.000Z');
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  c = collectionsOf(db);
  await ensureIndexes(db);
  const base = { kind: 'wallet', currency: 'EUR', createdAt: new Date(0) } as const;
  await c.accounts.insertMany([
    { ...base, _id: 'acc-alice', ownerId: 'alice', balance: 10_000n },
    { ...base, _id: 'acc-bob', ownerId: 'bob', balance: 0n },
  ]);
  const deps = { uow: new MongoUnitOfWork(client, db), clock, newId: () => randomUUID() };
  transfers = new TransferService({ ...deps, kyc: policy });
  kyc = new KycService({ ...deps, policy });
});

describe('KYC on MongoDB', () => {
  it('starts everyone at none, and keeps the level an operator sets', async () => {
    expect((await kyc.status('alice')).level).toBe('none');

    await level('alice', 'basic');

    expect((await kyc.status('alice')).level).toBe('basic');
    expect(await c.kyc.findOne({ _id: 'alice' })).toMatchObject({ level: 'basic', setBy: 'ops-1' });
  });
  it('refuses an unverified user and moves nothing', async () => {
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);

    expect(await balance('acc-alice')).toBe(10_000n);
  });
  it('adds up a day, and starts again on the next UTC day', async () => {
    await level('alice', 'basic');
    await pay(500n);
    await pay(300n);
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);

    now.value = Date.parse('2026-01-02T00:00:00.000Z');
    await pay(500n);

    expect(await balance('acc-alice')).toBe(8_700n);
  });
  it('lets only what fits through when payments arrive at the same time', async () => {
    await level('alice', 'basic');

    const results = await Promise.allSettled(Array.from({ length: 6 }, () => pay(300n)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof KycLimitError),
    ).toHaveLength(4);
    expect(await balance('acc-alice')).toBe(9_400n);
    expect((await c.kycUsage.find().toArray()).map((d) => d.sent)).toEqual([600n]);
  });
  it('does not count a payment that failed for lack of money', async () => {
    await level('alice', 'basic');
    await c.accounts.updateOne({ _id: 'acc-alice' }, { $set: { balance: 100n } });

    await expect(pay(400n)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(await c.kycUsage.countDocuments()).toBe(0);
  });
  it('lets the counter expire after the day, with a margin', async () => {
    await level('alice', 'basic');
    await pay(100n);

    const doc = await c.kycUsage.findOne();

    expect(doc?.expiresAt.toISOString()).toBe('2026-01-04T00:00:00.000Z');
  });
});
