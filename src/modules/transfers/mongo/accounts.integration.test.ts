import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../../shared/clock.js';
import { AccountService } from '../account-service.js';
import { AccountNotFoundError } from '../errors.js';
import { MongoAccountRepository } from './account-repository.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: Collections;
let service: AccountService;

// Every call is 1 ms later, so creation order is deterministic.
const steppingClock = (): Clock => {
  let t = 0;
  return { now: () => new Date((t += 1)) };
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
  service = new AccountService({
    accounts: new MongoAccountRepository(db),
    clock: steppingClock(),
    newId: () => randomUUID(),
  });
});
afterEach(async () => {
  await db.dropDatabase();
});

describe('AccountService on MongoDB', () => {
  it('opens a wallet with a zero int64 balance and returns it again on repeat', async () => {
    const first = await service.openWallet('alice', 'EUR');
    const again = await service.openWallet('alice', 'EUR');

    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.account.id).toBe(first.account.id);
    expect(again.account.balance).toBe(0n);
    expect(await c.accounts.countDocuments()).toBe(1);
  });

  it('opens exactly one wallet under 30 parallel requests for the same owner and currency', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, () => service.openWallet('alice', 'EUR')),
    );

    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.account.id)).size).toBe(1);
    expect(await c.accounts.countDocuments({ ownerId: 'alice', currency: 'EUR' })).toBe(1);
  });

  it('enforces the one-wallet rule in the database itself, below the service', async () => {
    const repo = new MongoAccountRepository(db);
    const account = {
      ownerId: 'alice',
      kind: 'wallet',
      currency: 'EUR',
      createdAt: new Date(0),
    } as const;
    await repo.insert({ ...account, id: 'a1' });

    await expect(repo.insert({ ...account, id: 'a2' })).rejects.toThrow();
    expect(await c.accounts.countDocuments()).toBe(1);
  });

  it('allows other currencies, other owners and external accounts next to a wallet', async () => {
    await service.openWallet('alice', 'EUR');
    await service.openWallet('alice', 'USD');
    await service.openWallet('bob', 'EUR');
    await c.accounts.insertOne({
      _id: 'psp-1',
      ownerId: 'alice',
      kind: 'external',
      currency: 'EUR',
      balance: 0n,
      createdAt: new Date(0),
    });

    expect(await c.accounts.countDocuments()).toBe(4);
  });

  it('lists the caller’s accounts oldest first and hides other users’ accounts', async () => {
    const usd = await service.openWallet('alice', 'USD');
    const eur = await service.openWallet('alice', 'EUR');
    await service.openWallet('bob', 'EUR');

    expect((await service.list('alice')).map((a) => a.id)).toEqual([
      usd.account.id,
      eur.account.id,
    ]);
    await expect(service.get('bob', usd.account.id)).rejects.toBeInstanceOf(AccountNotFoundError);
  });
});
