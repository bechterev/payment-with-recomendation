import { beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { ChargebackService, RefundService, ReversalService } from './adjustments.js';
import { auditLedger, type AuditInput, type ViolationCode } from './audit.js';
import type { TransferRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { pspAccountId, PSP_OWNER, TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

let store: InMemoryStore;
let input: AuditInput;
let payment: TransferRecord;
let reversed: TransferRecord;

const codes = (i: AuditInput): ViolationCode[] => auditLedger(i).map((v) => v.code);
const withTransfer = (id: string, change: (t: TransferRecord) => TransferRecord): AuditInput => ({
  ...input,
  transfers: input.transfers.map((t) => (t.id === id ? change(t) : t)),
});
const withAccount = (id: string, balance: bigint, opening?: bigint): AuditInput => ({
  ...input,
  accounts: input.accounts.map((a) =>
    a.id === id ? { ...a, balance, ...(opening === undefined ? {} : { opening }) } : a,
  ),
});

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed({ id: 'a', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 1_000n);
  store.seed({ id: 'b', ownerId: 'bob', kind: 'wallet', currency: 'EUR' }, 0n);
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );
  let n = 0;
  const deps = { uow: store.uow, clock: systemClock, newId: () => `t-${String((n += 1))}` };
  const transfers = new TransferService(deps);
  await new TopUpService(transfers).credit({
    id: 'ev1',
    walletId: 'b',
    amount: money(500n, 'EUR'),
  });
  const paid = await transfers.execute({
    ownerId: 'alice',
    idempotencyKey: 'p1',
    fromAccountId: 'a',
    toAccountId: 'b',
    amount: money(300n, 'EUR'),
  });
  await new RefundService(deps).execute({
    ownerId: 'bob',
    idempotencyKey: 'r1',
    transferId: paid.transfer.id,
    amount: money(100n, 'EUR'),
  });
  const second = await transfers.execute({
    ownerId: 'alice',
    idempotencyKey: 'p2',
    fromAccountId: 'a',
    toAccountId: 'b',
    amount: money(200n, 'EUR'),
  });
  await new ReversalService(deps).execute({
    operatorId: 'ops',
    idempotencyKey: 'v1',
    transferId: second.transfer.id,
    reason: 'duplicate',
  });
  await new ChargebackService(deps).execute({
    eventId: 'cb1',
    paymentEventId: 'ev1',
    amount: money(50n, 'EUR'),
  });
  input = store.auditInput(new Map([['a', 1_000n]]));
  payment = store.transferRecord(paid.transfer.id) as TransferRecord;
  reversed = store.transferRecord(second.transfer.id) as TransferRecord;
});

describe('auditLedger', () => {
  it('finds nothing wrong in books that went through payments, a refund, a reversal and a chargeback', () => {
    expect(auditLedger(input)).toEqual([]);
    expect(input.transfers.map((t) => t.kind ?? 'payment').sort()).toEqual([
      'chargeback',
      'payment',
      'payment',
      'payment',
      'refund',
      'reversal',
    ]);
  });
  it('allows a wallet below zero when a chargeback took it there, and only then', async () => {
    const deps = {
      uow: store.uow,
      clock: systemClock,
      newId: () => `x-${String(store.transferCount())}`,
    };
    const transfers = new TransferService(deps);
    await new TopUpService(transfers).credit({
      id: 'ev2',
      walletId: 'a',
      amount: money(100n, 'EUR'),
    });
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: 'spend',
      fromAccountId: 'a',
      toAccountId: 'b',
      amount: money(900n, 'EUR'),
    });
    await new ChargebackService(deps).execute({
      eventId: 'cb2',
      paymentEventId: 'ev2',
      amount: money(100n, 'EUR'),
    });
    const after = store.auditInput(new Map([['a', 1_000n]]));

    expect(after.accounts.find((a) => a.id === 'a')?.balance).toBe(-100n);
    expect(auditLedger(after)).toEqual([]);
    expect(codes(withAccount('a', -1n))).toContain('negative_wallet');
  });

  it.each<[string, () => AuditInput, ViolationCode]>([
    [
      'a transfer that lost an entry',
      () => ({ ...input, entries: input.entries.filter((e) => e !== input.entries[0]) }),
      'transfer_entries_mismatch',
    ],
    [
      'a transfer with an entry too many',
      () => ({
        ...input,
        entries: [...input.entries, input.entries[0] as (typeof input.entries)[0]],
      }),
      'transfer_entries_mismatch',
    ],
    [
      'an entry for a transfer that does not exist',
      () => ({
        ...input,
        entries: [
          ...input.entries,
          { transferId: 'ghost', accountId: 'a', direction: 'debit', amount: money(1n, 'EUR') },
        ],
      }),
      'entry_without_transfer',
    ],
    [
      'an entry on an account that does not exist',
      () => ({
        ...input,
        entries: [
          ...input.entries,
          {
            transferId: payment.id,
            accountId: 'nowhere',
            direction: 'debit',
            amount: money(1n, 'EUR'),
          },
        ],
      }),
      'entry_unknown_account',
    ],
    [
      'an entry in the wrong currency',
      () => ({
        ...input,
        entries: input.entries.map((e, i) =>
          i === 0 ? { ...e, amount: money(e.amount.amount, 'USD') } : e,
        ),
      }),
      'entry_currency_mismatch',
    ],
    [
      'a debit that is not the amount of its transfer',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'debit'
            ? { ...e, amount: money(e.amount.amount + 1n, 'EUR') }
            : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    [
      'a credit that is not the amount of its transfer',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'credit'
            ? { ...e, amount: money(e.amount.amount + 1n, 'EUR') }
            : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    [
      'a debit in another currency than its transfer',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'debit'
            ? { ...e, amount: money(e.amount.amount, 'USD') }
            : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    [
      'a credit in another currency than its transfer',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'credit'
            ? { ...e, amount: money(e.amount.amount, 'USD') }
            : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    [
      'a credit on the wrong account',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'credit' ? { ...e, accountId: 'a' } : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    [
      'a debit on the wrong account',
      () => ({
        ...input,
        entries: input.entries.map((e) =>
          e.transferId === payment.id && e.direction === 'debit' ? { ...e, accountId: 'b' } : e,
        ),
      }),
      'transfer_entries_mismatch',
    ],
    ['a cached balance that drifted', () => withAccount('b', 1n), 'balance_mismatch'],
    [
      'money that appeared from nowhere',
      () => withAccount('a', (input.accounts.find((a) => a.id === 'a')?.balance ?? 0n) + 5n),
      'money_not_conserved',
    ],
    ['a wallet below zero for no reason', () => withAccount('a', -5n), 'negative_wallet'],
    [
      'a transfer in a state that is never stored',
      () => withTransfer(payment.id, (t) => ({ ...t, status: 'failed' })),
      'unexpected_status',
    ],
    [
      'a refunded total that is not what the refunds add up to',
      () => withTransfer(payment.id, (t) => ({ ...t, refundedMinor: 250n })),
      'refunded_total_mismatch',
    ],
    [
      'more taken back than was paid',
      () => withTransfer(payment.id, (t) => ({ ...t, amount: money(50n, 'EUR') })),
      'over_refunded',
    ],
    [
      'a reversed payment whose reversal is gone',
      () => ({ ...input, transfers: input.transfers.filter((t) => t.kind !== 'reversal') }),
      'reversal_mismatch',
    ],
    [
      'a reversal of another amount than the payment',
      () => ({
        ...input,
        transfers: input.transfers.map((t) =>
          t.kind === 'reversal' ? { ...t, amount: money(t.amount.amount - 1n, 'EUR') } : t,
        ),
      }),
      'reversal_mismatch',
    ],
    [
      'a reversal that does not start where the payment ended',
      () => ({
        ...input,
        transfers: input.transfers.map((t) =>
          t.kind === 'reversal' ? { ...t, fromAccountId: 'a' } : t,
        ),
      }),
      'reversal_mismatch',
    ],
    [
      'a reversal that does not end where the payment started',
      () => ({
        ...input,
        transfers: input.transfers.map((t) =>
          t.kind === 'reversal' ? { ...t, toAccountId: 'b' } : t,
        ),
      }),
      'reversal_mismatch',
    ],
    [
      'a payment reversed twice',
      () => {
        const reversal = input.transfers.find((t) => t.kind === 'reversal') as TransferRecord;
        return {
          ...input,
          transfers: [...input.transfers, { ...reversal, id: 'second-reversal' }],
        };
      },
      'reversal_mismatch',
    ],
    [
      'a reversal of a payment that is not marked reversed',
      () => withTransfer(reversed.id, (t) => ({ ...t, status: 'completed' })),
      'reversal_mismatch',
    ],
    [
      'a reversed payment that was also refunded',
      () => withTransfer(payment.id, (t) => ({ ...t, status: 'reversed' })),
      'reversed_with_refunds',
    ],
    [
      'a correction that points at nothing',
      () => ({
        ...input,
        transfers: input.transfers.map((t) =>
          t.kind === 'refund' ? { ...t, relatedTransferId: 'ghost' } : t,
        ),
      }),
      'adjustment_without_payment',
    ],
    [
      'an idempotency key that points at a missing transfer',
      () => ({
        ...input,
        keys: [...(input.keys ?? []), { ownerId: 'x', key: 'k', transferId: 'ghost' }],
      }),
      'key_without_transfer',
    ],
    [
      'the same key twice',
      () => ({ ...input, keys: [...(input.keys ?? []), ...(input.keys ?? []).slice(0, 1)] }),
      'duplicate_key',
    ],
    [
      'two keys for one transfer',
      () => ({
        ...input,
        keys: [...(input.keys ?? []), { ownerId: 'x', key: 'other', transferId: payment.id }],
      }),
      'transfer_with_many_keys',
    ],
  ])('finds %s', (_name, tamper, code) => {
    expect(codes(tamper())).toContain(code);
  });

  it('takes exactly the payment as the limit of what may be taken back', () => {
    const exact = withTransfer(payment.id, (t) => ({ ...t, amount: money(100n, 'EUR') }));
    const less = withTransfer(payment.id, (t) => ({ ...t, amount: money(99n, 'EUR') }));

    expect(codes(exact)).not.toContain('over_refunded');
    expect(codes(less)).toContain('over_refunded');
  });
  it('sees a reversed payment that was refunded by even the smallest amount', async () => {
    let n = 100;
    const deps = { uow: store.uow, clock: systemClock, newId: () => `s-${String((n += 1))}` };
    const paid = await new TransferService(deps).execute({
      ownerId: 'alice',
      idempotencyKey: 'small',
      fromAccountId: 'a',
      toAccountId: 'b',
      amount: money(10n, 'EUR'),
    });
    await new RefundService(deps).execute({
      ownerId: 'bob',
      idempotencyKey: 'small-refund',
      transferId: paid.transfer.id,
      amount: money(1n, 'EUR'),
    });
    const now = store.auditInput(new Map([['a', 1_000n]]));

    const tampered = {
      ...now,
      transfers: now.transfers.map((t) =>
        t.id === paid.transfer.id ? { ...t, status: 'reversed' as const } : t,
      ),
    };

    expect(codes(tampered)).toContain('reversed_with_refunds');
  });
  it('names what and where in each finding', () => {
    const [finding] = auditLedger(withAccount('b', 1n));

    expect(finding).toMatchObject({ code: 'balance_mismatch', subject: 'b' });
    expect(finding?.detail).toMatch(/stored 1, the ledger gives/);
  });
  it('leaves idempotency keys alone when it is not given any', () => {
    const without: AuditInput = {
      accounts: input.accounts,
      transfers: input.transfers,
      entries: input.entries,
    };

    expect(auditLedger(without)).toEqual([]);
  });
});
