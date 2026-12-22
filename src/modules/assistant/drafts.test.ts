import { beforeEach, describe, expect, it, vi } from 'vitest';
import { money } from '../../shared/money.js';
import { InsufficientFundsError } from '../ledger/index.js';
import {
  AccountNotFoundError,
  AccountService,
  CurrencyMismatchError,
  InMemoryStore,
  TransferService,
} from '../transfers/index.js';
import { DraftExpiredError, DraftNotFoundError, InvalidDraftError } from './errors.js';
import { DraftService, type DraftInput } from './drafts.js';
import { InMemoryDraftStore } from './testing/in-memory-drafts.js';
import { N } from './testing/numbers.js';
import { TestClock } from './testing/test-clock.js';

const TTL = 10 * 60_000;
let store: InMemoryStore;
let clock: TestClock;
let drafts: DraftService;
let draftStore: InMemoryDraftStore;
let n: number;

const input = (over: Partial<{ from: string; to: string; cents: bigint }> = {}): DraftInput => ({
  fromAccountId: over.from ?? 'wa',
  toAccountNumber: over.to ?? N.bob,
  amount: money(over.cents ?? 300n, 'EUR'),
});

beforeEach(() => {
  n = 0;
  clock = new TestClock();
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: N.alice },
    1000n,
  );
  store.seed({ id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: N.bob }, 0n);
  store.seed(
    { id: 'wu', ownerId: 'alice', kind: 'wallet', currency: 'USD', number: N.aliceUsd },
    0n,
  );
  const newId = (): string => `id-${String((n += 1))}`;
  draftStore = new InMemoryDraftStore();
  drafts = new DraftService({
    store: draftStore,
    accounts: new AccountService({ accounts: store.accounts, clock, newId }),
    recipients: store.accounts,
    profiles: store.profiles,
    transfers: new TransferService({ uow: store.uow, clock, newId }),
    clock,
    newId,
    ttlMs: TTL,
  });
});

describe('DraftService.create: who is the recipient', () => {
  it('records the recipient’s masked name so the user can check who gets the money', async () => {
    await store.profiles.set('bob', 'Bob Middle Keller');

    const { draft } = await drafts.create('alice', input());

    expect(draft.toHolder).toBe('Bob K.');
    expect(draft.toHolder).not.toMatch(/Middle|eller/);
  });
  it('leaves the name out when the recipient has not set one', async () => {
    const { draft } = await drafts.create('alice', input());

    expect(draft).not.toHaveProperty('toHolder');
  });
  it('does not take the name from anyone but the account’s owner', async () => {
    await store.profiles.set('alice', 'Alice Smith');

    const { draft } = await drafts.create('alice', input());

    expect(draft).not.toHaveProperty('toHolder');
  });
});

describe('DraftService.create', () => {
  it('creates a pending draft and moves no money', async () => {
    const { draft } = await drafts.create('alice', input());

    expect(draft).toMatchObject({
      userId: 'alice',
      fromAccountId: 'wa',
      toAccountId: 'wb',
      amount: money(300n, 'EUR'),
      status: 'pending',
    });
    expect(draft.expiresAt.getTime() - draft.createdAt.getTime()).toBe(TTL);
    expect(store.balance('wa')).toBe(1000n);
    expect(store.transferCount()).toBe(0);
  });
  it('warns when the balance does not cover the amount, but still drafts', async () => {
    const result = await drafts.create('alice', input({ cents: 5000n }));

    expect(result.insufficientFunds).toBe(true);
    expect((await drafts.create('alice', input({ cents: 1000n }))).insufficientFunds).toBe(false);
  });
  it('rejects a source account that is not the caller’s, or does not exist', async () => {
    await expect(drafts.create('alice', input({ from: 'wb' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    await expect(drafts.create('alice', input({ from: 'nope' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });
  describe('the recipient, given by public account number', () => {
    it('is found by the number, and the draft remembers both the number and the account', async () => {
      const { draft } = await drafts.create('alice', input());

      expect(draft).toMatchObject({ toAccountId: 'wb', toAccountNumber: N.bob });
    });
    it('can be typed the way people print numbers', async () => {
      const { draft } = await drafts.create('alice', input({ to: ' 9999-9999-9951 ' }));

      expect(draft).toMatchObject({ toAccountId: 'wb', toAccountNumber: N.bob });
    });
    it('must have valid check digits: a typo is refused before any lookup', async () => {
      const error = await drafts.create('alice', input({ to: N.bobTypo })).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InvalidDraftError);
      expect((error as Error).message).toMatch(/not a valid account number/);
    });
    it.each(['', 'bob', 'wb', '12345', 'DE89370400440532013000'])(
      'refuses %j as a number',
      async (to) => {
        await expect(drafts.create('alice', input({ to }))).rejects.toBeInstanceOf(
          InvalidDraftError,
        );
      },
    );
    it('must exist', async () => {
      await expect(drafts.create('alice', input({ to: N.nobody }))).rejects.toBeInstanceOf(
        InvalidDraftError,
      );
    });
    it('must be able to receive the currency of the amount', async () => {
      // aliceUsd is alice's USD account, bob's account is EUR: 5 USD cannot go there.
      await expect(
        drafts.create('alice', {
          fromAccountId: 'wu',
          toAccountNumber: N.bob,
          amount: money(500n, 'USD'),
        }),
      ).rejects.toBeInstanceOf(InvalidDraftError);
    });
    it('is not told apart: an unknown number and a wrong currency fail the same way', async () => {
      const missing = await drafts
        .create('alice', input({ to: N.nobody }))
        .catch((e: unknown) => e);
      const wrong = await drafts
        .create('alice', {
          fromAccountId: 'wu',
          toAccountNumber: N.bob,
          amount: money(500n, 'USD'),
        })
        .catch((e: unknown) => e);

      expect((missing as Error).message).toBe((wrong as Error).message);
    });
    it('may belong to someone else, and may be another of the caller’s own accounts', async () => {
      store.seed(
        { id: 'wa2', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: N.aliceTwo },
        0n,
      );

      await expect(drafts.create('alice', input({ to: N.bob }))).resolves.toBeDefined();
      await expect(drafts.create('alice', input({ to: N.aliceTwo }))).resolves.toBeDefined();
    });
    it('cannot be an account without a public number (provider accounts)', async () => {
      store.seed({ id: 'psp-EUR', ownerId: 'system:psp', kind: 'external', currency: 'EUR' }, 0n);

      await expect(drafts.create('alice', input({ to: 'psp-EUR' }))).rejects.toBeInstanceOf(
        InvalidDraftError,
      );
    });
    it('stores nothing when it refuses', async () => {
      await drafts.create('alice', input({ to: N.nobody })).catch(() => undefined);

      expect(store.transferCount()).toBe(0);
      await expect(drafts.confirm('alice', 'id-1')).rejects.toBeInstanceOf(DraftNotFoundError);
    });
  });
  it('rejects a currency that differs from the source account', async () => {
    await expect(
      drafts.create('alice', { ...input(), amount: money(5n, 'USD') }),
    ).rejects.toBeInstanceOf(CurrencyMismatchError);
  });
  it('rejects a transfer to the same account', async () => {
    await expect(drafts.create('alice', input({ to: N.alice }))).rejects.toBeInstanceOf(
      InvalidDraftError,
    );
  });
});

describe('DraftService.confirm', () => {
  it('executes the transfer exactly as drafted, under the user’s identity', async () => {
    const { draft } = await drafts.create('alice', input());

    const result = await drafts.confirm('alice', draft.id);

    expect(result.replayed).toBe(false);
    expect(result.transfer).toMatchObject({
      fromAccountId: 'wa',
      toAccountId: 'wb',
      ownerId: 'alice',
    });
    expect(store.balance('wa')).toBe(700n);
    expect(store.balance('wb')).toBe(300n);
  });
  it('is idempotent: confirming again changes nothing and returns the same transfer', async () => {
    const { draft } = await drafts.create('alice', input());
    const first = await drafts.confirm('alice', draft.id);

    const again = await drafts.confirm('alice', draft.id);

    expect(again.replayed).toBe(true);
    expect(again.transfer.id).toBe(first.transfer.id);
    expect(store.balance('wa')).toBe(700n);
    expect(store.transferCount()).toBe(1);
  });
  it('moves money once when confirmed concurrently (double click)', async () => {
    const { draft } = await drafts.create('alice', input());

    const results = await Promise.all(
      Array.from({ length: 8 }, () => drafts.confirm('alice', draft.id)),
    );

    expect(new Set(results.map((r) => r.transfer.id)).size).toBe(1);
    expect(store.balance('wa')).toBe(700n);
    expect(store.transferCount()).toBe(1);
  });
  it('treats another user’s draft and an unknown id alike: not found, no money moved', async () => {
    const { draft } = await drafts.create('alice', input());

    await expect(drafts.confirm('bob', draft.id)).rejects.toBeInstanceOf(DraftNotFoundError);
    await expect(drafts.confirm('alice', 'nope')).rejects.toBeInstanceOf(DraftNotFoundError);
    expect(store.balance('wa')).toBe(1000n);
  });
  it('refuses an expired draft and moves nothing', async () => {
    const { draft } = await drafts.create('alice', input());
    clock.advance(TTL + 1);

    await expect(drafts.confirm('alice', draft.id)).rejects.toBeInstanceOf(DraftExpiredError);
    expect(store.balance('wa')).toBe(1000n);
  });
  it('accepts the confirmation exactly at the expiry instant', async () => {
    const { draft } = await drafts.create('alice', input());
    clock.advance(TTL);

    await expect(drafts.confirm('alice', draft.id)).resolves.toMatchObject({ replayed: false });
  });
  it('still replays an already confirmed draft after it would have expired', async () => {
    const { draft } = await drafts.create('alice', input());
    await drafts.confirm('alice', draft.id);
    clock.advance(TTL * 10);

    await expect(drafts.confirm('alice', draft.id)).resolves.toMatchObject({ replayed: true });
    expect(store.transferCount()).toBe(1);
  });
  describe('when the process dies after the money moved but before the draft was marked', () => {
    const paidButUnmarked = async (): Promise<string> => {
      const { draft } = await drafts.create('alice', input());
      vi.spyOn(draftStore, 'markConfirmed').mockRejectedValueOnce(new Error('crash'));
      await expect(drafts.confirm('alice', draft.id)).rejects.toThrow('crash');
      expect(store.balance('wa')).toBe(700n);
      expect((await draftStore.get(draft.id))?.status).toBe('pending');
      return draft.id;
    };

    it('says the transfer happened, not "expired", however late the user asks again', async () => {
      const id = await paidButUnmarked();
      clock.advance(TTL * 10);

      const again = await drafts.confirm('alice', id);

      expect(again.replayed).toBe(true);
      expect(store.balance('wa')).toBe(700n);
      expect(store.transferCount()).toBe(1);
    });
    it('marks the draft confirmed on the way, with that transfer', async () => {
      const id = await paidButUnmarked();
      clock.advance(TTL + 1);

      const again = await drafts.confirm('alice', id);

      expect(await draftStore.get(id)).toMatchObject({
        status: 'confirmed',
        transferId: again.transfer.id,
      });
    });
    it('still tells nobody else about the draft', async () => {
      const id = await paidButUnmarked();
      clock.advance(TTL + 1);

      await expect(drafts.confirm('bob', id)).rejects.toBeInstanceOf(DraftNotFoundError);
    });
  });
  it('propagates insufficient funds and leaves the draft pending so it can be retried', async () => {
    const { draft } = await drafts.create('alice', input({ cents: 5000n }));

    await expect(drafts.confirm('alice', draft.id)).rejects.toBeInstanceOf(InsufficientFundsError);
    store.seed({ id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 9000n);
    await expect(drafts.confirm('alice', draft.id)).resolves.toMatchObject({ replayed: false });
  });
  it('keeps drafts of the same content separate: each confirmation is its own transfer', async () => {
    const a = await drafts.create('alice', input());
    const b = await drafts.create('alice', input());

    await drafts.confirm('alice', a.draft.id);
    await drafts.confirm('alice', b.draft.id);

    expect(store.transferCount()).toBe(2);
    expect(store.balance('wa')).toBe(400n);
  });
});
