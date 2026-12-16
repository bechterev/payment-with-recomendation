import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { balanceOf, InsufficientFundsError } from '../ledger/index.js';
import { ChargebackService, ReversalService } from './adjustments.js';
import {
  AlreadyReversedError,
  CurrencyMismatchError,
  IdempotencyConflictError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  TransferNotFoundError,
} from './errors.js';
import type { AccountRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { PSP_OWNER, TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const psp: AccountRecord = { id: 'psp-EUR', ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' };
const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };

let store: InMemoryStore;
let transfers: TransferService;
let topUps: TopUpService;
let chargebacks: ChargebackService;
let reversals: ReversalService;

const topUp = async (eventId = 'evt-1', cents = 500n): Promise<string> =>
  (
    await transfers.execute({
      ownerId: PSP_OWNER,
      idempotencyKey: eventId,
      fromAccountId: psp.id,
      toAccountId: alice.id,
      amount: money(cents, 'EUR'),
    })
  ).transfer.id;
const chargeback = (
  over: {
    eventId?: string;
    paymentEventId?: string;
    cents?: bigint;
    currency?: 'EUR' | 'USD';
  } = {},
): ReturnType<ChargebackService['execute']> =>
  chargebacks.execute({
    eventId: over.eventId ?? 'cb-1',
    paymentEventId: over.paymentEventId ?? 'evt-1',
    amount: money(over.cents ?? 500n, over.currency ?? 'EUR'),
  });

beforeEach(() => {
  store = new InMemoryStore();
  for (const a of [alice, bob, psp]) store.seed(a, 0n);
  let n = 0;
  const deps = { uow: store.uow, clock, newId: () => `id-${String((n += 1))}` };
  transfers = new TransferService(deps);
  topUps = new TopUpService(transfers);
  chargebacks = new ChargebackService(deps);
  reversals = new ReversalService(deps);
});

describe('ChargebackService', () => {
  it('takes the money back from the wallet and returns it to the provider account', async () => {
    const original = await topUp();

    const { transfer, replayed } = await chargeback();

    expect(replayed).toBe(false);
    expect(transfer).toMatchObject({
      kind: 'chargeback',
      relatedTransferId: original,
      fromAccountId: alice.id,
      toAccountId: psp.id,
      amount: money(500n, 'EUR'),
      status: 'completed',
      ownerId: PSP_OWNER,
    });
    expect([store.balance(alice.id), store.balance(psp.id)]).toEqual([0n, 0n]);
  });
  it('records a balanced pair of ledger entries and keeps the ledger consistent', async () => {
    await topUp();
    const { transfer } = await chargeback();

    const mine = store.entries().filter((e) => e.transferId === transfer.id);

    expect(mine.map((e) => [e.accountId, e.direction, e.amount.amount])).toEqual([
      [alice.id, 'debit', 500n],
      [psp.id, 'credit', 500n],
    ]);
    expect(balanceOf(alice.id, 'EUR', store.entries())).toBe(store.balance(alice.id));
    expect(balanceOf(psp.id, 'EUR', store.entries())).toBe(store.balance(psp.id));
  });
  it('keeps the original top-up as it was and only counts what was charged back', async () => {
    const original = await topUp();

    await chargeback({ cents: 200n });

    expect(store.transferRecord(original)).toMatchObject({
      status: 'completed',
      refundedMinor: 200n,
    });
  });
  it('takes the money even when the wallet already spent it: the balance goes negative', async () => {
    await topUp();
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: 'spend',
      fromAccountId: alice.id,
      toAccountId: bob.id,
      amount: money(300n, 'EUR'),
    });

    await chargeback();

    expect(store.balance(alice.id)).toBe(-300n);
    expect(store.balance(bob.id)).toBe(300n);
    expect(store.balance(psp.id)).toBe(0n);
  });
  it('leaves an overdrawn wallet unable to pay until it is topped up again', async () => {
    await topUp();
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: 'spend',
      fromAccountId: alice.id,
      toAccountId: bob.id,
      amount: money(300n, 'EUR'),
    });
    await chargeback();

    await expect(
      transfers.execute({
        ownerId: 'alice',
        idempotencyKey: 'again',
        fromAccountId: alice.id,
        toAccountId: bob.id,
        amount: money(1n, 'EUR'),
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
    await topUps.credit({ id: 'evt-2', walletId: alice.id, amount: money(400n, 'EUR') });
    expect(store.balance(alice.id)).toBe(100n);
  });
  it('is idempotent: a re-delivered chargeback event takes nothing a second time', async () => {
    await topUp();
    const first = await chargeback();

    const again = await chargeback();

    expect(again.replayed).toBe(true);
    expect(again.transfer.id).toBe(first.transfer.id);
    expect(store.balance(alice.id)).toBe(0n);
    expect(store.entries().filter((e) => e.transferId === first.transfer.id)).toHaveLength(2);
  });
  it('refuses the same event id for a different payment or amount', async () => {
    await topUp();
    await topUp('evt-2');
    await chargeback({ cents: 100n });

    await expect(chargeback({ cents: 200n })).rejects.toBeInstanceOf(IdempotencyConflictError);
    await expect(chargeback({ paymentEventId: 'evt-2', cents: 100n })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
  });
  it('allows several partial chargebacks up to the paid amount, and not a cent more', async () => {
    await topUp();
    await chargeback({ eventId: 'cb-1', cents: 300n });
    await chargeback({ eventId: 'cb-2', cents: 200n });

    await expect(chargeback({ eventId: 'cb-3', cents: 1n })).rejects.toBeInstanceOf(
      RefundTooLargeError,
    );
    expect(store.balance(alice.id)).toBe(0n);
  });
  it('does not confuse a chargeback event id with a payment event id', async () => {
    await topUp('same-id');

    await expect(
      chargeback({ eventId: 'same-id', paymentEventId: 'same-id' }),
    ).resolves.toMatchObject({ replayed: false });
    expect(store.balance(alice.id)).toBe(0n);
  });
  it('refuses a chargeback larger than the payment and moves nothing', async () => {
    await topUp();

    await expect(chargeback({ cents: 501n })).rejects.toBeInstanceOf(RefundTooLargeError);
    expect(store.balance(alice.id)).toBe(500n);
    expect(store.idempotencyCount()).toBe(1);
  });
  it('answers "not found" for a payment event it has not seen (events can arrive out of order)', async () => {
    await expect(chargeback({ paymentEventId: 'evt-unknown' })).rejects.toBeInstanceOf(
      TransferNotFoundError,
    );
    await topUp('evt-unknown');
    await expect(chargeback({ paymentEventId: 'evt-unknown' })).resolves.toMatchObject({
      replayed: false,
    });
  });
  it('refuses another currency than the payment', async () => {
    await topUp();

    await expect(chargeback({ currency: 'USD' })).rejects.toBeInstanceOf(CurrencyMismatchError);
    expect(store.balance(alice.id)).toBe(500n);
  });
  it('only charges back provider top-ups: not a chargeback itself', async () => {
    await topUp();
    await chargeback({ cents: 100n });

    await expect(
      chargeback({ eventId: 'cb-2', paymentEventId: 'chargeback:cb-1', cents: 50n }),
    ).rejects.toBeInstanceOf(NotRefundableError);
  });
  it('blocks a later operator reversal of a top-up that was partly charged back', async () => {
    const original = await topUp();
    await chargeback({ cents: 100n });

    await expect(
      reversals.execute({
        operatorId: 'ops',
        idempotencyKey: 'rev',
        transferId: original,
        reason: 'duplicate',
      }),
    ).rejects.toBeInstanceOf(NotReversibleError);
    expect(store.balance(alice.id)).toBe(400n);
  });
});

describe('chargebacks that cannot or need not be applied', () => {
  it('says "already reversed" when an operator undid the top-up by hand before the event came', async () => {
    const original = await topUp();
    await reversals.execute({
      operatorId: 'ops',
      idempotencyKey: 'rev',
      transferId: original,
      reason: 'disputed',
    });

    await expect(chargeback()).rejects.toBeInstanceOf(AlreadyReversedError);
    expect([store.balance(alice.id), store.balance(psp.id)]).toEqual([0n, 0n]);
  });
  it('refuses a top-up that went to something other than a wallet', async () => {
    const ext: AccountRecord = {
      id: 'acc-ext',
      ownerId: 'system:other',
      kind: 'external',
      currency: 'EUR',
    };
    store.seed(ext, 0n);
    await transfers.execute({
      ownerId: PSP_OWNER,
      idempotencyKey: 'evt-ext',
      fromAccountId: psp.id,
      toAccountId: ext.id,
      amount: money(100n, 'EUR'),
    });

    await expect(chargeback({ paymentEventId: 'evt-ext', cents: 100n })).rejects.toBeInstanceOf(
      NotRefundableError,
    );
  });
});

describe('overdraft is for chargebacks only', () => {
  it('an ordinary payment can never take a wallet below zero', async () => {
    await topUp();

    await expect(
      transfers.execute({
        ownerId: 'alice',
        idempotencyKey: 'too-much',
        fromAccountId: alice.id,
        toAccountId: bob.id,
        amount: money(501n, 'EUR'),
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(store.balance(alice.id)).toBe(500n);
  });
});
