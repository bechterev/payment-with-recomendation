import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { AccountService } from './account-service.js';
import { parseAccountNumber } from './account-number.js';
import {
  AccountNotFoundError,
  DuplicateAccountNumberError,
  DuplicateWalletError,
} from './errors.js';
import type { AccountRepository } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';

let store: InMemoryStore;
let tick: number;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) };
const build = (accounts: AccountRepository = store.accounts, prefix = 'acc'): AccountService => {
  let n = 0;
  return new AccountService({ accounts, clock, newId: () => `${prefix}-${String((n += 1))}` });
};
let service: AccountService;

beforeEach(() => {
  store = new InMemoryStore();
  tick = 0;
  service = build();
});

describe('account numbers', () => {
  it('gives every new wallet a valid public number', async () => {
    const { account } = await service.openWallet('alice', 'EUR');

    expect(account.number).toBeDefined();
    expect(parseAccountNumber(account.number ?? '')).toBe(account.number);
  });
  it('gives different wallets different numbers', async () => {
    const a = await service.openWallet('alice', 'EUR');
    const b = await service.openWallet('alice', 'USD');
    const c = await service.openWallet('bob', 'EUR');

    expect(new Set([a.account.number, b.account.number, c.account.number]).size).toBe(3);
  });
  it('keeps the number when the wallet is opened again', async () => {
    const first = await service.openWallet('alice', 'EUR');
    const again = await service.openWallet('alice', 'EUR');

    expect(again.account.number).toBe(first.account.number);
  });
  it('can be found by its number, and an unknown number is simply not found', async () => {
    const { account } = await service.openWallet('alice', 'EUR');

    expect((await store.accounts.findByNumber(account.number ?? ''))?.id).toBe(account.id);
    expect(await store.accounts.findByNumber('100000000093')).toBeUndefined();
  });
  it('draws another number when one is already taken', async () => {
    await build(store.accounts, 'x').openWallet('bob', 'EUR');
    const taken = (await store.accounts.listByOwner('bob'))[0]?.number ?? '';
    const numbers = [taken, taken, '100000000093'];
    const picky = new AccountService({
      accounts: store.accounts,
      clock,
      newId: () => 'acc-picky',
      newNumber: () => numbers.shift() ?? '999999999951',
    });

    const { account } = await picky.openWallet('alice', 'EUR');

    expect(account.number).toBe('100000000093');
  });
  it('gives up after a few collisions instead of looping forever', async () => {
    await build(store.accounts, 'x').openWallet('bob', 'EUR');
    const taken = (await store.accounts.listByOwner('bob'))[0]?.number ?? '';
    let draws = 0;
    const stuck = new AccountService({
      accounts: store.accounts,
      clock,
      newId: () => 'acc-stuck',
      newNumber: () => {
        draws += 1;
        return taken;
      },
    });

    await expect(stuck.openWallet('alice', 'EUR')).rejects.toBeInstanceOf(
      DuplicateAccountNumberError,
    );
    expect(draws).toBeLessThanOrEqual(10);
  });
  it('is refused by the store when a number is reused', async () => {
    const a = await service.openWallet('alice', 'EUR');

    await expect(
      store.accounts.insert({
        id: 'other',
        ownerId: 'carol',
        kind: 'wallet',
        currency: 'EUR',
        number: a.account.number ?? '',
        createdAt: new Date(0),
      }),
    ).rejects.toBeInstanceOf(DuplicateAccountNumberError);
  });
});

describe('AccountService.openWallet', () => {
  it('opens an empty wallet owned by the caller', async () => {
    const { account, created } = await service.openWallet('alice', 'EUR');

    expect(created).toBe(true);
    expect(account).toMatchObject({
      id: 'acc-1',
      ownerId: 'alice',
      kind: 'wallet',
      currency: 'EUR',
      balance: 0n,
    });
    expect(account.createdAt).toEqual(new Date(Date.UTC(2026, 0, 1, 0, 0, 0)));
  });

  it('is idempotent: the same owner and currency returns the existing wallet', async () => {
    const first = await service.openWallet('alice', 'EUR');
    const again = await service.openWallet('alice', 'EUR');

    expect(again.created).toBe(false);
    expect(again.account).toEqual(first.account);
    expect(await service.list('alice')).toHaveLength(1);
  });

  it('gives each owner and each currency its own wallet', async () => {
    const eur = await service.openWallet('alice', 'EUR');
    const usd = await service.openWallet('alice', 'USD');
    const bob = await service.openWallet('bob', 'EUR');

    expect(new Set([eur.account.id, usd.account.id, bob.account.id]).size).toBe(3);
  });

  it('recovers when a concurrent request opens the same wallet first', async () => {
    const winner = build(store.accounts, 'winner');
    let raced = false;
    const racing: AccountRepository = {
      ...store.accounts,
      insert: async (account) => {
        if (!raced) {
          raced = true;
          await winner.openWallet('alice', 'EUR');
          throw new DuplicateWalletError();
        }
        return store.accounts.insert(account);
      },
    };

    const result = await build(racing).openWallet('alice', 'EUR');

    expect(result.created).toBe(false);
    expect(result.account.id).toBe('winner-1');
    expect(await service.list('alice')).toHaveLength(1);
  });
});

describe('AccountService.get / list', () => {
  it('returns the caller’s account with its balance', async () => {
    const { account } = await service.openWallet('alice', 'EUR');
    store.seed({ id: account.id, ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 250n);

    expect((await service.get('alice', account.id)).balance).toBe(250n);
  });

  it('does not reveal accounts of other users or unknown ids', async () => {
    const { account } = await service.openWallet('alice', 'EUR');

    await expect(service.get('mallory', account.id)).rejects.toBeInstanceOf(AccountNotFoundError);
    await expect(service.get('alice', 'nope')).rejects.toBeInstanceOf(AccountNotFoundError);
  });

  it('lists only the caller’s accounts, oldest first', async () => {
    const usd = await service.openWallet('alice', 'USD');
    const eur = await service.openWallet('alice', 'EUR');
    await service.openWallet('bob', 'EUR');

    const listed = await service.list('alice');

    expect(listed.map((a) => a.id)).toEqual([usd.account.id, eur.account.id]);
  });

  it('sorts by creation time whatever order the storage returns', async () => {
    const usd = await service.openWallet('alice', 'USD');
    const eur = await service.openWallet('alice', 'EUR');
    const reversed: AccountRepository = {
      ...store.accounts,
      listByOwner: async (ownerId) => (await store.accounts.listByOwner(ownerId)).reverse(),
    };

    const listed = await build(reversed).list('alice');

    expect(listed.map((a) => a.id)).toEqual([usd.account.id, eur.account.id]);
  });

  it('returns an empty list for a user without accounts', async () => {
    expect(await service.list('nobody')).toEqual([]);
  });
});
