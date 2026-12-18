import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import { RefundService } from '../adjustments.js';
import {
  ReversalAlreadyRequestedError,
  ReversalRequestDecidedError,
  SameOperatorError,
} from '../errors.js';
import { ReversalRequestService } from '../reversal-requests.js';
import { TransferService } from '../transfer-service.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';
import { MongoUnitOfWork } from './unit-of-work.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: Collections;
let transfers: TransferService;
let refunds: RefundService;
let requests: ReversalRequestService;

let keyCounter = 0;
const nextKey = (): string => `k-${String((keyCounter += 1))}`;
const balance = async (id: string): Promise<bigint> =>
  (await c.accounts.findOne({ _id: id }))?.balance ?? 0n;
const pay = async (): Promise<string> =>
  (
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: money(400n, 'EUR'),
    })
  ).transfer.id;
const ask = (
  transferId: string,
  operatorId = 'ops-1',
): ReturnType<ReversalRequestService['request']> =>
  requests.request({ operatorId, idempotencyKey: nextKey(), transferId, reason: 'duplicate' });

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
  const base = { kind: 'wallet', currency: 'EUR', createdAt: new Date(0) } as const;
  await c.accounts.insertMany([
    { ...base, _id: 'acc-alice', ownerId: 'alice', balance: 1000n },
    { ...base, _id: 'acc-bob', ownerId: 'bob', balance: 0n },
  ]);
  const deps = { uow: new MongoUnitOfWork(client, db), clock: systemClock, newId: randomUUID };
  transfers = new TransferService(deps);
  refunds = new RefundService(deps);
  requests = new ReversalRequestService(deps);
});

describe('reversal requests on MongoDB', () => {
  it('moves the money back only after a different operator approves', async () => {
    const transferId = await pay();
    const { request } = await ask(transferId);

    expect(await balance('acc-alice')).toBe(600n);
    const approved = await requests.approve({ operatorId: 'ops-2', requestId: request.id });

    expect(approved.request).toMatchObject({ status: 'approved', decidedBy: 'ops-2' });
    expect(await balance('acc-alice')).toBe(1000n);
    expect(await balance('acc-bob')).toBe(0n);
  });

  it('refuses the operator who asked, and leaves the request pending', async () => {
    const { request } = await ask(await pay());

    await expect(
      requests.approve({ operatorId: 'ops-1', requestId: request.id }),
    ).rejects.toBeInstanceOf(SameOperatorError);
    expect(await c.reversalRequests.findOne({ _id: request.id })).toMatchObject({
      status: 'pending',
    });
    expect(await balance('acc-alice')).toBe(600n);
  });

  it('lets exactly one of several racing approvers do the reversal', async () => {
    const { request } = await ask(await pay());

    const results = await Promise.allSettled(
      ['ops-2', 'ops-3', 'ops-4', 'ops-5'].map((operatorId) =>
        requests.approve({ operatorId, requestId: request.id }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results.filter(
        (r) => r.status === 'rejected' && r.reason instanceof ReversalRequestDecidedError,
      ),
    ).toHaveLength(3);
    expect(await balance('acc-alice')).toBe(1000n);
  });

  it('keeps the request pending when the reversal can no longer be done', async () => {
    const transferId = await pay();
    const { request } = await ask(transferId);
    await refunds.execute({
      ownerId: 'bob',
      idempotencyKey: nextKey(),
      transferId,
      amount: money(100n, 'EUR'),
    });

    await expect(
      requests.approve({ operatorId: 'ops-2', requestId: request.id }),
    ).rejects.toThrow();
    expect(await c.reversalRequests.findOne({ _id: request.id })).toMatchObject({
      status: 'pending',
    });
  });

  it('cannot approve what was rejected, and lists by status newest first', async () => {
    const first = await ask(await pay());
    const second = await ask(await pay());
    await requests.reject({ operatorId: 'ops-2', requestId: first.request.id, note: 'no' });

    await expect(
      requests.approve({ operatorId: 'ops-3', requestId: first.request.id }),
    ).rejects.toBeInstanceOf(ReversalRequestDecidedError);
    expect((await requests.list('pending')).map((r) => r.id)).toEqual([second.request.id]);
    expect((await requests.list(undefined)).map((r) => r.id)).toHaveLength(2);
  });

  it('allows only one pending request per payment, even when asked at the same moment', async () => {
    const transferId = await pay();

    const results = await Promise.allSettled(
      ['ops-1', 'ops-2', 'ops-3'].map((operatorId) => ask(transferId, operatorId)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results.filter(
        (r) => r.status === 'rejected' && r.reason instanceof ReversalAlreadyRequestedError,
      ),
    ).toHaveLength(2);
    expect(await c.reversalRequests.countDocuments({ transferId, status: 'pending' })).toBe(1);
  });
});
