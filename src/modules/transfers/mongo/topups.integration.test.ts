import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import { AccountService } from '../account-service.js';
import { IdempotencyConflictError } from '../errors.js';
import { TopUpService, pspAccountId, type TopUpEvent } from '../topup-service.js';
import { TransferService } from '../transfer-service.js';
import { MongoAccountRepository } from './account-repository.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';
import { ensurePspAccounts } from './psp-accounts.js';
import { MongoUnitOfWork } from './unit-of-work.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: Collections;
let topUp: TopUpService;
let walletId: string;

const balance = async (id: string): Promise<bigint> =>
  (await c.accounts.findOne({ _id: id }))?.balance ?? 0n;
const event = (id: string, cents = 500n): TopUpEvent => ({
  id,
  walletId,
  amount: money(cents, 'EUR'),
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
  c = collectionsOf(db);
  await ensureIndexes(db);
  await ensurePspAccounts(db);
  const accounts = new AccountService({
    accounts: new MongoAccountRepository(db),
    clock: systemClock,
    newId: () => randomUUID(),
  });
  walletId = (await accounts.openWallet('alice', 'EUR')).account.id;
  topUp = new TopUpService(
    new TransferService({
      uow: new MongoUnitOfWork(client, db),
      clock: systemClock,
      newId: () => randomUUID(),
    }),
  );
});
afterEach(async () => {
  await db.dropDatabase();
});

describe('PSP top-up on MongoDB', () => {
  it('provisions PSP accounts idempotently and without touching an existing balance', async () => {
    await topUp.credit(event('evt_1'));
    await ensurePspAccounts(db);

    expect(await c.accounts.countDocuments({ kind: 'external' })).toBe(2);
    expect(await balance(pspAccountId('EUR'))).toBe(-500n);
  });
  it('credits the wallet and mirrors it on the PSP account with two ledger entries', async () => {
    await topUp.credit(event('evt_1'));

    expect(await balance(walletId)).toBe(500n);
    expect(await balance(pspAccountId('EUR'))).toBe(-500n);
    expect(await c.ledgerEntries.countDocuments()).toBe(2);
  });
  it('credits exactly once when the same event is delivered 20 times in parallel', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => topUp.credit(event('evt_1'))),
    );

    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await balance(walletId)).toBe(500n);
    expect(await c.transfers.countDocuments()).toBe(1);
    expect(await c.ledgerEntries.countDocuments()).toBe(2);
  });
  it('rejects a reused event id with a different amount and keeps the first credit', async () => {
    await topUp.credit(event('evt_1'));

    await expect(topUp.credit(event('evt_1', 900n))).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
    expect(await balance(walletId)).toBe(500n);
  });
});
