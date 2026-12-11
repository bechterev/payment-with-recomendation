import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import { balanceOf, InsufficientFundsError, type LedgerEntry } from '../../ledger/index.js';
import { IdempotencyConflictError } from '../errors.js';
import { TransferService, type TransferCommand } from '../transfer-service.js';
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
let service: TransferService;

const command = (over: Partial<TransferCommand> = {}): TransferCommand => ({
  ownerId: 'alice',
  idempotencyKey: 'key-1',
  fromAccountId: 'acc-alice',
  toAccountId: 'acc-bob',
  amount: money(10n, 'EUR'),
  ...over,
});

const balanceDoc = async (id: string): Promise<bigint> =>
  (await c.accounts.findOne({ _id: id }))?.balance ?? 0n;

const ledgerEntries = async (): Promise<LedgerEntry[]> =>
  (await c.ledgerEntries.find().toArray()).map((d) => ({
    transferId: d.transferId,
    accountId: d.accountId,
    direction: d.direction,
    amount: money(d.amount, d.currency),
  }));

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
      _id: 'acc-alice',
      ownerId: 'alice',
      kind: 'wallet',
      currency: 'EUR',
      balance: 100n,
      createdAt: new Date(0),
    },
    {
      _id: 'acc-bob',
      ownerId: 'bob',
      kind: 'wallet',
      currency: 'EUR',
      balance: 0n,
      createdAt: new Date(0),
    },
  ]);
  service = new TransferService({
    uow: new MongoUnitOfWork(client, db),
    clock: systemClock,
    newId: () => randomUUID(),
  });
});
afterEach(async () => {
  await db.dropDatabase();
});

describe('TransferService on MongoDB', () => {
  it('persists the transfer, both ledger entries and both balances atomically', async () => {
    const { transfer } = await service.execute(command());

    expect(transfer.status).toBe('completed');
    expect(await balanceDoc('acc-alice')).toBe(90n);
    expect(await balanceDoc('acc-bob')).toBe(10n);
    expect(await c.ledgerEntries.countDocuments()).toBe(2);
    expect(await c.transfers.countDocuments()).toBe(1);
  });

  it('replays an identical request and rejects a different one under the same key', async () => {
    const first = await service.execute(command());
    const again = await service.execute(command());
    expect(again.replayed).toBe(true);
    expect(again.transfer.id).toBe(first.transfer.id);
    expect(await balanceDoc('acc-alice')).toBe(90n);

    await expect(service.execute(command({ amount: money(11n, 'EUR') }))).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
  });

  it('rolls back everything on insufficient funds', async () => {
    await expect(service.execute(command({ amount: money(101n, 'EUR') }))).rejects.toBeInstanceOf(
      InsufficientFundsError,
    );
    expect(await balanceDoc('acc-alice')).toBe(100n);
    expect(await c.ledgerEntries.countDocuments()).toBe(0);
    expect(await c.idempotency.countDocuments()).toBe(0);
  });

  it('never overdraws: 50 parallel debits of 10 from a balance of 100 succeed exactly 10 times', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        service.execute(command({ idempotencyKey: `race-${String(i)}` })),
      ),
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(succeeded).toHaveLength(10);
    for (const f of failed) expect(f.reason).toBeInstanceOf(InsufficientFundsError);

    expect(await balanceDoc('acc-alice')).toBe(0n);
    expect(await balanceDoc('acc-bob')).toBe(100n);
    expect(await c.ledgerEntries.countDocuments()).toBe(20);
  });

  it('processes 20 parallel requests with the same key exactly once', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.execute(command({ idempotencyKey: 'same' }))),
    );

    expect(new Set(results.map((r) => r.transfer.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await balanceDoc('acc-alice')).toBe(90n);
    expect(await c.transfers.countDocuments()).toBe(1);
    expect(await c.ledgerEntries.countDocuments()).toBe(2);
  });

  it('keeps cached balances equal to the ledger after concurrent transfers', async () => {
    await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        service.execute(
          command({
            idempotencyKey: `mix-${String(i)}`,
            amount: money(BigInt((i % 7) + 1), 'EUR'),
          }),
        ),
      ),
    );

    const entries = await ledgerEntries();
    expect(await balanceDoc('acc-alice')).toBe(100n + balanceOf('acc-alice', 'EUR', entries));
    expect(await balanceDoc('acc-bob')).toBe(balanceOf('acc-bob', 'EUR', entries));
    expect((await balanceDoc('acc-alice')) + (await balanceDoc('acc-bob'))).toBe(100n);
  });
});
