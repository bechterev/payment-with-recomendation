import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { balanceOf, InsufficientFundsError, LedgerError } from '../ledger/index.js';
import { RefundService, ReversalService } from './adjustments.js';
import {
  CurrencyMismatchError,
  IdempotencyConflictError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  TransferNotFoundError,
} from './errors.js';
import type { AccountRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { TransferService } from './transfer-service.js';

const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const carol = wallet('acc-carol', 'carol');
const psp: AccountRecord = {
  id: 'acc-psp',
  ownerId: 'system:psp',
  kind: 'external',
  currency: 'EUR',
};
const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };

let store: InMemoryStore;
let transfers: TransferService;
let refunds: RefundService;
let reversals: ReversalService;

/** alice pays bob 400 (transfer "pay-1"); alice 600, bob 400 afterwards. */
const pay = async (amount = 400n): Promise<string> => {
  const { transfer } = await transfers.execute({
    ownerId: 'alice',
    idempotencyKey: `pay-${String(store.transferCount())}`,
    fromAccountId: alice.id,
    toAccountId: bob.id,
    amount: money(amount, 'EUR'),
  });
  return transfer.id;
};
const refund = (
  transferId: string,
  over: { ownerId?: string; key?: string; amount?: bigint } = {},
): ReturnType<RefundService['execute']> =>
  refunds.execute({
    ownerId: over.ownerId ?? 'bob',
    idempotencyKey: over.key ?? 'refund-1',
    transferId,
    ...(over.amount === undefined ? {} : { amount: money(over.amount, 'EUR') }),
  });
const reverse = (
  transferId: string,
  over: { operatorId?: string; key?: string; reason?: string } = {},
): ReturnType<ReversalService['execute']> =>
  reversals.execute({
    operatorId: over.operatorId ?? 'ops-1',
    idempotencyKey: over.key ?? 'reverse-1',
    transferId,
    reason: over.reason ?? 'duplicate payment',
  });

beforeEach(() => {
  store = new InMemoryStore();
  for (const a of [alice, bob, carol, psp]) store.seed(a, a === alice ? 1000n : 0n);
  let n = 0;
  const deps = { uow: store.uow, clock, newId: () => `id-${String((n += 1))}` };
  transfers = new TransferService(deps);
  refunds = new RefundService(deps);
  reversals = new ReversalService(deps);
});

describe('RefundService', () => {
  it('returns the whole amount to the payer when no amount is given', async () => {
    const original = await pay();

    const { transfer, replayed } = await refund(original);

    expect(replayed).toBe(false);
    expect(transfer).toMatchObject({
      kind: 'refund',
      relatedTransferId: original,
      fromAccountId: bob.id,
      toAccountId: alice.id,
      amount: money(400n, 'EUR'),
      status: 'completed',
      ownerId: 'bob',
    });
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([1000n, 0n]);
  });
  it('writes two balanced ledger entries for the refund and leaves the ledger consistent', async () => {
    const original = await pay();
    const { transfer } = await refund(original, { amount: 150n });

    const mine = store.entries().filter((e) => e.transferId === transfer.id);

    expect(mine.map((e) => [e.accountId, e.direction, e.amount.amount])).toEqual([
      [bob.id, 'debit', 150n],
      [alice.id, 'credit', 150n],
    ]);
    expect(balanceOf(alice.id, 'EUR', store.entries())).toBe(store.balance(alice.id) - 1000n);
    expect(balanceOf(bob.id, 'EUR', store.entries())).toBe(store.balance(bob.id));
  });
  it('allows several partial refunds up to the original amount, and not a cent more', async () => {
    const original = await pay();

    await refund(original, { key: 'r1', amount: 100n });
    await refund(original, { key: 'r2', amount: 300n });

    await expect(refund(original, { key: 'r3', amount: 1n })).rejects.toBeInstanceOf(
      RefundTooLargeError,
    );
    expect(store.balance(alice.id)).toBe(1000n);
  });
  it('refunds only what is left when no amount is given after a partial refund', async () => {
    const original = await pay();
    await refund(original, { key: 'r1', amount: 100n });

    const { transfer } = await refund(original, { key: 'r2' });

    expect(transfer.amount).toEqual(money(300n, 'EUR'));
  });
  it('refuses more than was paid and moves nothing', async () => {
    const original = await pay();

    await expect(refund(original, { amount: 401n })).rejects.toBeInstanceOf(RefundTooLargeError);

    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([600n, 400n]);
    expect(store.transferCount()).toBe(1);
  });
  it('refuses nothing left to refund, a zero amount and another currency', async () => {
    const original = await pay();
    await refund(original, { key: 'all' });

    await expect(refund(original, { key: 'again' })).rejects.toBeInstanceOf(RefundTooLargeError);
    const other = await pay(100n);
    await expect(refund(other, { key: 'zero', amount: 0n })).rejects.toBeInstanceOf(LedgerError);
    await expect(
      refunds.execute({
        ownerId: 'bob',
        idempotencyKey: 'usd',
        transferId: other,
        amount: money(10n, 'USD'),
      }),
    ).rejects.toBeInstanceOf(CurrencyMismatchError);
  });

  describe('who may refund', () => {
    it.each([
      ['the payer', 'alice'],
      ['a stranger', 'carol'],
    ])('answers "not found" for %s, exactly like an unknown id', async (_who, ownerId) => {
      const original = await pay();

      const forbidden = await refund(original, { ownerId }).catch((e: unknown) => e);
      const unknown = await refund('nope', { ownerId }).catch((e: unknown) => e);

      expect(forbidden).toBeInstanceOf(TransferNotFoundError);
      expect(unknown).toBeInstanceOf(TransferNotFoundError);
      expect((forbidden as Error).message).toBe((unknown as Error).message);
      expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([600n, 400n]);
    });
  });

  describe('what may be refunded', () => {
    it('refuses a provider top-up: that money would leave the system, it is not a refund', async () => {
      const { transfer: topUp } = await transfers.execute({
        ownerId: 'system:psp',
        idempotencyKey: 'evt-1',
        fromAccountId: psp.id,
        toAccountId: carol.id,
        amount: money(500n, 'EUR'),
      });

      await expect(refund(topUp.id, { ownerId: 'carol' })).rejects.toBeInstanceOf(
        NotRefundableError,
      );
      expect(store.balance(carol.id)).toBe(500n);
      expect(store.balance(psp.id)).toBe(-500n);
    });
    it('refuses to refund a refund', async () => {
      const original = await pay();
      const { transfer: first } = await refund(original, { amount: 100n });

      await expect(refund(first.id, { ownerId: 'alice', key: 'back' })).rejects.toBeInstanceOf(
        NotRefundableError,
      );
    });
    it('refuses a reversed payment', async () => {
      const original = await pay();
      await reverse(original);

      await expect(refund(original)).rejects.toBeInstanceOf(NotRefundableError);
    });
  });

  it('fails when the recipient has already spent the money, and records no refund', async () => {
    const original = await pay();
    await transfers.execute({
      ownerId: 'bob',
      idempotencyKey: 'spend',
      fromAccountId: bob.id,
      toAccountId: carol.id,
      amount: money(400n, 'EUR'),
    });

    await expect(refund(original)).rejects.toBeInstanceOf(InsufficientFundsError);
    // The failed attempt left no trace: once funds are back, the full amount can still be refunded.
    await transfers.execute({
      ownerId: 'carol',
      idempotencyKey: 'give-back',
      fromAccountId: carol.id,
      toAccountId: bob.id,
      amount: money(400n, 'EUR'),
    });
    const { transfer } = await refund(original, { key: 'retry' });
    expect(transfer.amount).toEqual(money(400n, 'EUR'));
  });

  describe('idempotency', () => {
    it('replays the same request: one refund, same transfer', async () => {
      const original = await pay();
      const first = await refund(original, { amount: 100n });

      const again = await refund(original, { amount: 100n });

      expect(again.replayed).toBe(true);
      expect(again.transfer.id).toBe(first.transfer.id);
      expect(store.balance(alice.id)).toBe(700n);
    });
    it('rejects the same key for another amount or another transfer', async () => {
      const original = await pay();
      const other = await pay(50n);
      await refund(original, { amount: 100n });

      await expect(refund(original, { amount: 101n })).rejects.toBeInstanceOf(
        IdempotencyConflictError,
      );
      await expect(refund(other, { amount: 100n })).rejects.toBeInstanceOf(
        IdempotencyConflictError,
      );
    });
    it('does not let a refund key collide with a payment key of the same user', async () => {
      const original = await pay();
      await transfers.execute({
        ownerId: 'bob',
        idempotencyKey: 'shared-key',
        fromAccountId: bob.id,
        toAccountId: carol.id,
        amount: money(10n, 'EUR'),
      });

      await expect(refund(original, { key: 'shared-key' })).rejects.toBeInstanceOf(
        IdempotencyConflictError,
      );
      expect(store.balance(alice.id)).toBe(600n);
    });
  });

  it('never refunds more than the original amount in total, even when requests race', async () => {
    const original = await pay();

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        refund(original, { key: `race-${String(i)}`, amount: 100n }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([1000n, 0n]);
  });
});

describe('the store’s own guards (what the database must enforce when services race)', () => {
  it('addRefunded refuses a total above the payment amount and changes nothing', async () => {
    const original = await pay();

    const results = await store.uow.run(async (tx) => [
      await tx.transfers.addRefunded(original, 300n),
      await tx.transfers.addRefunded(original, 101n),
      await tx.transfers.addRefunded(original, 100n),
      await tx.transfers.addRefunded(original, 1n),
    ]);

    expect(results).toEqual([true, false, true, false]);
    expect(store.transferRecord(original)?.refundedMinor).toBe(400n);
  });
  it('markReversed refuses a payment that has refunds, and one that is already reversed', async () => {
    const refunded = await pay();
    const clean = await pay(50n);
    await store.uow.run((tx) => tx.transfers.addRefunded(refunded, 1n));

    const results = await store.uow.run(async (tx) => [
      await tx.transfers.markReversed(refunded),
      await tx.transfers.markReversed(clean),
      await tx.transfers.markReversed(clean),
    ]);

    expect(results).toEqual([false, true, false]);
  });
});

describe('ReversalService', () => {
  it('undoes a completed payment: money returns, the original is marked reversed', async () => {
    const original = await pay();

    const { transfer, replayed } = await reverse(original, { reason: 'sent to the wrong person' });

    expect(replayed).toBe(false);
    expect(transfer).toMatchObject({
      kind: 'reversal',
      relatedTransferId: original,
      fromAccountId: bob.id,
      toAccountId: alice.id,
      amount: money(400n, 'EUR'),
      reason: 'sent to the wrong person',
      ownerId: 'ops-1',
      status: 'completed',
    });
    expect(store.transferRecord(original)?.status).toBe('reversed');
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([1000n, 0n]);
  });
  it('keeps the original ledger entries and adds new ones: history is never rewritten', async () => {
    const original = await pay();
    const before = store.entries().filter((e) => e.transferId === original);

    await reverse(original);

    expect(store.entries().filter((e) => e.transferId === original)).toEqual(before);
    expect(store.entries()).toHaveLength(4);
  });
  it('can charge back a provider top-up', async () => {
    const { transfer: topUp } = await transfers.execute({
      ownerId: 'system:psp',
      idempotencyKey: 'evt-1',
      fromAccountId: psp.id,
      toAccountId: carol.id,
      amount: money(500n, 'EUR'),
    });

    await reverse(topUp.id);

    expect([store.balance(carol.id), store.balance(psp.id)]).toEqual([0n, 0n]);
  });

  describe('what may be reversed', () => {
    it('refuses a payment that was already reversed', async () => {
      const original = await pay();
      await reverse(original);

      await expect(reverse(original, { key: 'again' })).rejects.toBeInstanceOf(NotReversibleError);
      expect(store.balance(alice.id)).toBe(1000n);
    });
    it('refuses a payment that was partly refunded', async () => {
      const original = await pay();
      await refund(original, { amount: 100n });

      await expect(reverse(original)).rejects.toBeInstanceOf(NotReversibleError);
      expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([700n, 300n]);
    });
    it('refuses to reverse a refund or a reversal', async () => {
      const original = await pay();
      const { transfer: refunded } = await refund(original, { amount: 100n });
      const other = await pay(50n);
      const { transfer: reversed } = await reverse(other, { key: 'rev-other' });

      await expect(reverse(refunded.id, { key: 'a' })).rejects.toBeInstanceOf(NotReversibleError);
      await expect(reverse(reversed.id, { key: 'b' })).rejects.toBeInstanceOf(NotReversibleError);
    });
    it('answers "not found" for an unknown transfer', async () => {
      await expect(reverse('nope')).rejects.toBeInstanceOf(TransferNotFoundError);
    });
  });

  it('fails when the recipient no longer has the money, and the payment stays completed', async () => {
    const original = await pay();
    await transfers.execute({
      ownerId: 'bob',
      idempotencyKey: 'spend',
      fromAccountId: bob.id,
      toAccountId: carol.id,
      amount: money(300n, 'EUR'),
    });

    await expect(reverse(original)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(store.transferRecord(original)?.status).toBe('completed');
    expect(store.balance(alice.id)).toBe(600n);
  });

  describe('idempotency', () => {
    it('replays the same request once', async () => {
      const original = await pay();
      const first = await reverse(original);

      const again = await reverse(original);

      expect(again.replayed).toBe(true);
      expect(again.transfer.id).toBe(first.transfer.id);
      expect(store.balance(alice.id)).toBe(1000n);
    });
    it('rejects the same key for another transfer', async () => {
      const original = await pay();
      const other = await pay(50n);
      await reverse(original);

      await expect(reverse(other)).rejects.toBeInstanceOf(IdempotencyConflictError);
    });
  });

  it('reverses once when two operators race on the same payment', async () => {
    const original = await pay();

    const results = await Promise.allSettled([
      reverse(original, { key: 'op-a', operatorId: 'ops-1' }),
      reverse(original, { key: 'op-b', operatorId: 'ops-2' }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([1000n, 0n]);
  });
});
