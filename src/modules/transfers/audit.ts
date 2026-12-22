import type { Currency } from '../../shared/money.js';
import type { AccountKind, LedgerEntry } from '../ledger/index.js';
import type { TransferRecord } from './ports.js';

/** One account as stored: the cached balance next to what it started with. */
export interface AuditAccount {
  readonly id: string;
  readonly kind: AccountKind;
  readonly currency: Currency;
  /** The cached balance (minor units), as the database holds it now. */
  readonly balance: bigint;
  /** What the account held before the first ledger entry (0 for accounts the ledger built up). */
  readonly opening: bigint;
}
export interface AuditKey {
  readonly ownerId: string;
  readonly key: string;
  readonly transferId: string;
}
export interface AuditInput {
  readonly accounts: readonly AuditAccount[];
  readonly transfers: readonly TransferRecord[];
  readonly entries: readonly LedgerEntry[];
  /** Idempotency records, when they should be checked too. */
  readonly keys?: readonly AuditKey[];
}

export type ViolationCode =
  | 'entry_without_transfer'
  | 'entry_unknown_account'
  | 'entry_currency_mismatch'
  | 'transfer_entries_mismatch'
  | 'unexpected_status'
  | 'balance_mismatch'
  | 'money_not_conserved'
  | 'negative_wallet'
  | 'adjustment_without_payment'
  | 'refunded_total_mismatch'
  | 'over_refunded'
  | 'reversal_mismatch'
  | 'reversed_with_refunds'
  | 'key_without_transfer'
  | 'duplicate_key'
  | 'transfer_with_many_keys';

export interface Violation {
  readonly code: ViolationCode;
  /** The account, transfer or key the finding is about. */
  readonly subject: string;
  readonly detail: string;
}

const isPayment = (t: TransferRecord): boolean => t.kind === undefined || t.kind === 'payment';

const groupBy = <T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
};

/**
 * Checks a ledger against the rules that must hold whatever happened to it (ADR 0032): every
 * transfer is exactly one debit and one credit of its amount; each cached balance is what the entries
 * add up to; money is neither made nor lost; only a chargeback can push a wallet below zero; the
 * refunded totals, reversals and idempotency keys agree with the transfers they belong to.
 *
 * It only reads. An empty answer means the books are consistent; each finding says what and where.
 */
export const auditLedger = (input: AuditInput): Violation[] => {
  const found: Violation[] = [];
  const add = (code: ViolationCode, subject: string, detail: string): void => {
    found.push({ code, subject, detail });
  };
  const accounts = new Map(input.accounts.map((a) => [a.id, a]));
  const transfers = new Map(input.transfers.map((t) => [t.id, t]));
  const entriesOf = groupBy(input.entries, (e) => e.transferId);

  for (const [transferId, entries] of entriesOf) {
    if (!transfers.has(transferId)) {
      add('entry_without_transfer', transferId, `${String(entries.length)} entries`);
    }
  }
  for (const e of input.entries) {
    const account = accounts.get(e.accountId);
    if (account === undefined) add('entry_unknown_account', e.transferId, e.accountId);
    else if (account.currency !== e.amount.currency) {
      add('entry_currency_mismatch', e.transferId, `${e.accountId} is ${account.currency}`);
    }
  }

  for (const t of input.transfers) {
    // Only finished transfers are ever written: a transfer that failed leaves nothing behind.
    if (t.status !== 'completed' && t.status !== 'reversed')
      add('unexpected_status', t.id, t.status);
    const entries = entriesOf.get(t.id) ?? [];
    const debit = entries.filter((e) => e.direction === 'debit');
    const credit = entries.filter((e) => e.direction === 'credit');
    const [d, c] = [debit[0], credit[0]];
    const exact =
      entries.length === 2 &&
      d?.accountId === t.fromAccountId &&
      c?.accountId === t.toAccountId &&
      d.amount.amount === t.amount.amount &&
      c.amount.amount === t.amount.amount &&
      d.amount.currency === t.amount.currency &&
      c.amount.currency === t.amount.currency;
    if (!exact) {
      add(
        'transfer_entries_mismatch',
        t.id,
        `${String(debit.length)} debit(s) and ${String(credit.length)} credit(s) for ${t.fromAccountId} -> ${t.toAccountId}`,
      );
    }
  }

  const chargedBack = new Set(
    input.transfers.filter((t) => t.kind === 'chargeback').map((t) => t.fromAccountId),
  );
  const entriesByAccount = groupBy(input.entries, (e) => e.accountId);
  const totals = new Map<Currency, { balance: bigint; opening: bigint }>();
  for (const a of input.accounts) {
    const net = (entriesByAccount.get(a.id) ?? []).reduce(
      (sum, e) => (e.direction === 'credit' ? sum + e.amount.amount : sum - e.amount.amount),
      0n,
    );
    const expected = a.opening + net;
    if (a.balance !== expected) {
      add(
        'balance_mismatch',
        a.id,
        `stored ${String(a.balance)}, the ledger gives ${String(expected)}`,
      );
    }
    if (a.kind === 'wallet' && a.balance < 0n && !chargedBack.has(a.id)) {
      add('negative_wallet', a.id, String(a.balance));
    }
    const total = totals.get(a.currency) ?? { balance: 0n, opening: 0n };
    totals.set(a.currency, {
      balance: total.balance + a.balance,
      opening: total.opening + a.opening,
    });
  }
  for (const [currency, total] of totals) {
    if (total.balance !== total.opening) {
      add(
        'money_not_conserved',
        currency,
        `${String(total.opening)} at the start, ${String(total.balance)} now`,
      );
    }
  }

  const corrections = new Map<string, TransferRecord[]>();
  for (const t of input.transfers) {
    if (t.kind !== 'refund' && t.kind !== 'reversal' && t.kind !== 'chargeback') continue;
    const related = t.relatedTransferId;
    if (related === undefined || !transfers.has(related)) {
      add('adjustment_without_payment', t.id, String(related));
      continue;
    }
    corrections.set(related, [...(corrections.get(related) ?? []), t]);
  }
  for (const p of input.transfers.filter(isPayment)) {
    const own = corrections.get(p.id) ?? [];
    // Refunds and chargebacks both count against `refundedMinor`, and together never exceed the payment.
    const taken = own
      .filter((t) => t.kind === 'refund' || t.kind === 'chargeback')
      .reduce((sum, t) => sum + t.amount.amount, 0n);
    if ((p.refundedMinor ?? 0n) !== taken) {
      add(
        'refunded_total_mismatch',
        p.id,
        `recorded ${String(p.refundedMinor ?? 0n)}, the transfers add up to ${String(taken)}`,
      );
    }
    if (taken > p.amount.amount) {
      add('over_refunded', p.id, `${String(taken)} taken back of ${String(p.amount.amount)}`);
    }
    const reversals = own.filter((t) => t.kind === 'reversal');
    const [reversal] = reversals;
    if (p.status === 'reversed') {
      const exact =
        reversals.length === 1 &&
        reversal?.amount.amount === p.amount.amount &&
        reversal.fromAccountId === p.toAccountId &&
        reversal.toAccountId === p.fromAccountId;
      if (!exact) add('reversal_mismatch', p.id, `${String(reversals.length)} reversal(s)`);
      if (taken > 0n) add('reversed_with_refunds', p.id, String(taken));
    } else if (reversals.length > 0) {
      add('reversal_mismatch', p.id, 'a reversal exists, but the payment is not marked reversed');
    }
  }

  if (input.keys !== undefined) {
    const seen = new Set<string>();
    for (const k of input.keys) {
      const id = JSON.stringify([k.ownerId, k.key]);
      if (seen.has(id)) add('duplicate_key', k.key, k.ownerId);
      seen.add(id);
      if (!transfers.has(k.transferId)) add('key_without_transfer', k.key, k.transferId);
    }
    for (const [transferId, keys] of groupBy(input.keys, (k) => k.transferId)) {
      if (keys.length > 1) add('transfer_with_many_keys', transferId, String(keys.length));
    }
  }
  return found;
};
