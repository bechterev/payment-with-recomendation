import { beforeEach, describe, expect, it } from 'vitest';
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
import { TestClock } from './testing/test-clock.js';

const TTL = 10 * 60_000;
let store: InMemoryStore;
let clock: TestClock;
let drafts: DraftService;
let n: number;

const input = (over: Partial<{ from: string; to: string; cents: bigint }> = {}): DraftInput => ({
  fromAccountId: over.from ?? 'wa',
  toAccountId: over.to ?? 'wb',
  amount: money(over.cents ?? 300n, 'EUR'),
});

beforeEach(() => {
  n = 0;
  clock = new TestClock();
  store = new InMemoryStore();
  store.seed({ id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 1000n);
  store.seed({ id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR' }, 0n);
  store.seed({ id: 'wu', ownerId: 'alice', kind: 'wallet', currency: 'USD' }, 0n);
  const newId = (): string => `id-${String((n += 1))}`;
  drafts = new DraftService({
    store: new InMemoryDraftStore(),
    accounts: new AccountService({ accounts: store.accounts, clock, newId }),
    recipients: store.accounts,
    transfers: new TransferService({ uow: store.uow, clock, newId }),
    clock,
    newId,
    ttlMs: TTL,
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
  describe('the recipient', () => {
    it('must exist', async () => {
      await expect(drafts.create('alice', input({ to: 'nope' }))).rejects.toBeInstanceOf(
        InvalidDraftError,
      );
    });
    it('must be able to receive the currency of the amount', async () => {
      // wu is alice's USD account, wb is bob's EUR account: 5 USD cannot go to wb.
      await expect(
        drafts.create('alice', {
          fromAccountId: 'wu',
          toAccountId: 'wb',
          amount: money(500n, 'USD'),
        }),
      ).rejects.toBeInstanceOf(InvalidDraftError);
    });
    it('is not told apart: a missing account and a wrong currency fail the same way', async () => {
      const missing = await drafts.create('alice', input({ to: 'nope' })).catch((e: unknown) => e);
      const wrong = await drafts
        .create('alice', { fromAccountId: 'wu', toAccountId: 'wb', amount: money(500n, 'USD') })
        .catch((e: unknown) => e);

      expect((missing as Error).message).toBe((wrong as Error).message);
    });
    it('may belong to someone else, and may be one of the caller’s own accounts', async () => {
      store.seed({ id: 'wa2', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 0n);

      await expect(drafts.create('alice', input({ to: 'wb' }))).resolves.toBeDefined();
      await expect(drafts.create('alice', input({ to: 'wa2' }))).resolves.toBeDefined();
    });
    it('stores nothing when it refuses', async () => {
      await drafts.create('alice', input({ to: 'nope' })).catch(() => undefined);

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
    await expect(drafts.create('alice', input({ to: 'wa' }))).rejects.toBeInstanceOf(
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
