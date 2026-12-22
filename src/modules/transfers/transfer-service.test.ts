import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../shared/money.js';
import type { Clock } from '../../shared/clock.js';
import { balanceOf, InsufficientFundsError, LedgerError } from '../ledger/index.js';
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  DuplicateIdempotencyKeyError,
  IdempotencyConflictError,
} from './errors.js';
import type { AccountRecord, UnitOfWork } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { TransferService, type TransferCommand } from './transfer-service.js';

const wallet = (id: string, ownerId: string, currency: 'EUR' | 'USD' = 'EUR'): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency,
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const psp: AccountRecord = { id: 'acc-psp', ownerId: 'psp', kind: 'external', currency: 'EUR' };
const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };

const command = (over: Partial<TransferCommand> = {}): TransferCommand => ({
  ownerId: 'alice',
  idempotencyKey: 'key-1',
  fromAccountId: alice.id,
  toAccountId: bob.id,
  amount: money(100n, 'EUR'),
  ...over,
});

let store: InMemoryStore;
let service: TransferService;
const build = (uow: UnitOfWork = store.uow): TransferService => {
  let n = 0;
  return new TransferService({ uow, clock, newId: () => `tr-${String((n += 1))}` });
};

beforeEach(() => {
  store = new InMemoryStore();
  store.seed(alice, 1000n);
  store.seed(bob, 0n);
  store.seed(psp, 0n);
  service = build();
});

describe('TransferService.execute', () => {
  it('moves money, writes a debit and a credit, and completes the transfer', async () => {
    const { transfer, replayed } = await service.execute(command());

    expect(replayed).toBe(false);
    expect(transfer).toMatchObject({ id: 'tr-1', status: 'completed', ownerId: 'alice' });
    expect(transfer.createdAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(store.balance(alice.id)).toBe(900n);
    expect(store.balance(bob.id)).toBe(100n);
    expect(store.entries().map((e) => [e.accountId, e.direction])).toEqual([
      [alice.id, 'debit'],
      [bob.id, 'credit'],
    ]);
  });

  it('replays the stored result for the same key and request, moving money only once', async () => {
    const first = await service.execute(command());
    const second = await service.execute(command());

    expect(second.replayed).toBe(true);
    expect(second.transfer).toEqual(first.transfer);
    expect(store.balance(alice.id)).toBe(900n);
    expect(store.entries()).toHaveLength(2);
    expect(store.transferCount()).toBe(1);
  });

  it('rejects the same key with a different request', async () => {
    await service.execute(command());
    await expect(service.execute(command({ amount: money(101n, 'EUR') }))).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
    expect(store.balance(alice.id)).toBe(900n);
  });

  it('keeps idempotency keys independent per owner', async () => {
    store.seed(wallet('acc-bob-2', 'bob'), 500n);
    await service.execute(command());
    const other = await service.execute(
      command({ ownerId: 'bob', fromAccountId: 'acc-bob-2', toAccountId: alice.id }),
    );
    expect(other.replayed).toBe(false);
  });

  it('fails on insufficient funds and persists nothing, including the idempotency key', async () => {
    await expect(service.execute(command({ amount: money(1001n, 'EUR') }))).rejects.toBeInstanceOf(
      InsufficientFundsError,
    );

    expect(store.balance(alice.id)).toBe(1000n);
    expect(store.entries()).toHaveLength(0);
    expect(store.idempotencyCount()).toBe(0);
  });

  it('allows spending the exact balance', async () => {
    await service.execute(command({ amount: money(1000n, 'EUR') }));
    expect(store.balance(alice.id)).toBe(0n);
  });

  it('rolls back everything when a later step fails', async () => {
    store.beforeLedgerAppend = () => {
      throw new Error('boom');
    };
    await expect(service.execute(command())).rejects.toThrow('boom');

    expect(store.balance(alice.id)).toBe(1000n);
    expect(store.balance(bob.id)).toBe(0n);
    expect(store.idempotencyCount()).toBe(0);
    expect(store.transferCount()).toBe(0);
  });

  it("refuses to debit someone else's account without revealing it exists", async () => {
    await expect(
      service.execute(command({ ownerId: 'mallory', fromAccountId: alice.id })),
    ).rejects.toBeInstanceOf(AccountNotFoundError);
    expect(store.balance(alice.id)).toBe(1000n);
  });

  it('rejects an unknown destination', async () => {
    await expect(service.execute(command({ toAccountId: 'nope' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });

  it('rejects a currency that does not match both accounts', async () => {
    await expect(service.execute(command({ amount: money(100n, 'USD') }))).rejects.toBeInstanceOf(
      CurrencyMismatchError,
    );
    store.seed(wallet('acc-usd', 'bob', 'USD'), 0n);
    await expect(service.execute(command({ toAccountId: 'acc-usd' }))).rejects.toBeInstanceOf(
      CurrencyMismatchError,
    );
  });

  it('rejects zero amounts and transfers to the same account', async () => {
    await expect(service.execute(command({ amount: money(0n, 'EUR') }))).rejects.toBeInstanceOf(
      LedgerError,
    );
    await expect(
      service.execute(command({ toAccountId: alice.id, idempotencyKey: 'k2' })),
    ).rejects.toBeInstanceOf(LedgerError);
  });

  it('lets the external account go negative (top-up from the payment provider)', async () => {
    await service.execute(
      command({ ownerId: 'psp', fromAccountId: psp.id, toAccountId: alice.id }),
    );
    expect(store.balance(psp.id)).toBe(-100n);
    expect(store.balance(alice.id)).toBe(1100n);
  });

  it('recovers when a concurrent request wins the same idempotency key', async () => {
    const winner = build();
    let raced = false;
    const racing: UnitOfWork = {
      run: async (fn) => {
        if (!raced) {
          raced = true;
          await winner.execute(command());
          throw new DuplicateIdempotencyKeyError();
        }
        return store.uow.run(fn);
      },
    };

    const result = await build(racing).execute(command());

    expect(result.replayed).toBe(true);
    expect(store.balance(alice.id)).toBe(900n);
    expect(store.transferCount()).toBe(1);
  });

  it('keeps the cached balances equal to the ledger and never negative for wallets', async () => {
    const ids = [alice.id, bob.id, 'acc-carol', psp.id] as const;
    const commandArb = fc.record({
      from: fc.constantFrom(...ids),
      to: fc.constantFrom(...ids),
      amount: fc.bigInt({ min: 1n, max: 800n }),
    });

    await fc.assert(
      fc.asyncProperty(fc.array(commandArb, { maxLength: 25 }), async (commands) => {
        const s = new InMemoryStore();
        s.seed(alice, 1000n);
        s.seed(bob, 500n);
        s.seed(wallet('acc-carol', 'alice'), 0n);
        s.seed(psp, 0n);
        const svc = new TransferService({ uow: s.uow, clock, newId: () => crypto.randomUUID() });

        for (const [i, c] of commands.entries()) {
          try {
            await svc.execute({
              ownerId: 'alice',
              idempotencyKey: `k-${String(i)}`,
              fromAccountId: c.from,
              toAccountId: c.to,
              amount: money(c.amount, 'EUR'),
            });
          } catch (error) {
            const expected =
              error instanceof InsufficientFundsError ||
              error instanceof LedgerError ||
              error instanceof AccountNotFoundError;
            expect(expected).toBe(true);
          }
        }

        const initial: Record<string, bigint> = {
          [alice.id]: 1000n,
          [bob.id]: 500n,
          'acc-carol': 0n,
          [psp.id]: 0n,
        };
        let total = 0n;
        for (const id of ids) {
          const balance = s.balance(id);
          expect(balance).toBe((initial[id] ?? 0n) + balanceOf(id, 'EUR', s.entries()));
          if (id !== psp.id) expect(balance).toBeGreaterThanOrEqual(0n);
          total += balance;
        }
        expect(total).toBe(1500n);
      }),
    );
  });
});

describe('TransferService.wasExecuted', () => {
  it('is true only for a key of this caller that has moved money', async () => {
    const { ownerId, idempotencyKey } = command();
    expect(await service.wasExecuted(ownerId, idempotencyKey)).toBe(false);

    await service.execute(command());

    expect(await service.wasExecuted(ownerId, idempotencyKey)).toBe(true);
    expect(await service.wasExecuted('somebody-else', idempotencyKey)).toBe(false);
    expect(await service.wasExecuted(ownerId, 'another-key')).toBe(false);
  });
  it('stays false when the transfer was refused', async () => {
    const refused = command({ amount: money(5000n, 'EUR') });

    await expect(service.execute(refused)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(await service.wasExecuted(refused.ownerId, refused.idempotencyKey)).toBe(false);
  });
});
