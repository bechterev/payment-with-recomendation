import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import { InsufficientFundsError } from '../../ledger/index.js';
import { KycRequestDecidedError, KycRequestPendingError, SameOperatorError } from '../errors.js';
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
/** Raises a level the way it must be done: one operator asks, a different one approves. */
const level = async (userId: string, to: 'basic' | 'full'): Promise<void> => {
  const asked = await kyc.request({ operatorId: 'ops-1', userId, level: to });
  await kyc.approve({ operatorId: 'ops-2', requestId: asked.id });
};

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
    expect(await c.kyc.findOne({ _id: 'alice' })).toMatchObject({ level: 'basic', setBy: 'ops-2' });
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

describe('raising a level on MongoDB', () => {
  const ask = (userId = 'alice', operatorId = 'ops-1'): ReturnType<KycService['request']> =>
    kyc.request({ operatorId, userId, level: 'basic' });

  it('changes nothing until a different operator approves, and then records both', async () => {
    const request = await ask();
    expect((await kyc.status('alice')).level).toBe('none');

    await kyc.approve({ operatorId: 'ops-2', requestId: request.id });

    expect((await kyc.status('alice')).level).toBe('basic');
    expect(await c.kycRequests.findOne({ _id: request.id })).toMatchObject({
      status: 'approved',
      requestedBy: 'ops-1',
      decidedBy: 'ops-2',
    });
  });
  it('refuses the operator who asked and leaves the request pending', async () => {
    const request = await ask();

    await expect(
      kyc.approve({ operatorId: 'ops-1', requestId: request.id }),
    ).rejects.toBeInstanceOf(SameOperatorError);

    expect(await c.kycRequests.findOne({ _id: request.id })).toMatchObject({ status: 'pending' });
    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('lets exactly one of several racing approvers decide it', async () => {
    const request = await ask();

    const results = await Promise.allSettled(
      ['ops-2', 'ops-3', 'ops-4', 'ops-5'].map((operatorId) =>
        kyc.approve({ operatorId, requestId: request.id }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof KycRequestDecidedError),
    ).toHaveLength(3);
  });
  it('allows only one pending request per user, even when two are asked at the same moment', async () => {
    const results = await Promise.allSettled(
      ['ops-1', 'ops-2', 'ops-3'].map((operatorId) => ask('alice', operatorId)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof KycRequestPendingError),
    ).toHaveLength(2);
    expect(await c.kycRequests.countDocuments({ userId: 'alice', status: 'pending' })).toBe(1);
  });
  it('allows a new request once the earlier one is decided, and lists newest first', async () => {
    const first = await ask();
    await kyc.reject({ operatorId: 'ops-2', requestId: first.id, note: 'no' });
    now.value += 1000;
    const second = await ask('alice', 'ops-3');

    expect((await kyc.list(undefined)).map((r) => r.id)).toEqual([second.id, first.id]);
    expect((await kyc.list('pending')).map((r) => r.id)).toEqual([second.id]);
  });
  it('applies a provider event, rejects the request it overtakes and ignores a stale event', async () => {
    const asked = await ask();
    const later = new Date(now.value + 1000);

    expect(
      await kyc.applyProviderEvent({ userId: 'alice', level: 'full', occurredAt: later }),
    ).toEqual({ status: 'applied' });

    expect(await c.kyc.findOne({ _id: 'alice' })).toMatchObject({
      level: 'full',
      setBy: 'provider:kyc',
      setAt: later,
    });
    expect(await c.kycRequests.findOne({ _id: asked.id })).toMatchObject({
      status: 'rejected',
      decidedBy: 'provider:kyc',
    });
    expect(
      await kyc.applyProviderEvent({ userId: 'alice', level: 'none', occurredAt: later }),
    ).toEqual({ status: 'stale' });
    expect((await kyc.status('alice')).level).toBe('full');
  });
  it('keeps the newest of events that are applied at the same moment', async () => {
    const events = [1, 2, 3, 4].map((n) => ({
      userId: 'alice',
      level: n % 2 === 0 ? ('basic' as const) : ('full' as const),
      occurredAt: new Date(now.value + n * 1000),
    }));

    await Promise.all(events.map((e) => kyc.applyProviderEvent(e)));

    expect(await c.kyc.findOne({ _id: 'alice' })).toMatchObject({
      level: 'basic',
      setAt: new Date(now.value + 4000),
    });
  });
});
