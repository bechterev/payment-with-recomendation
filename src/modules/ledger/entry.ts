import { isPositive, type Money } from '../../shared/money.js';

export type Direction = 'debit' | 'credit';
export type AccountKind = 'wallet' | 'external';

export interface LedgerEntry {
  readonly transferId: string;
  readonly accountId: string;
  readonly direction: Direction;
  readonly amount: Money;
}

export class LedgerError extends Error {}
export class InsufficientFundsError extends LedgerError {}

/** Double entry: exactly two entries, a debit on the source and a credit on the destination. */
export const buildTransferEntries = (
  transferId: string,
  fromAccountId: string,
  toAccountId: string,
  amount: Money,
): readonly [LedgerEntry, LedgerEntry] => {
  if (!isPositive(amount)) throw new LedgerError('transfer amount must be positive');
  if (fromAccountId === toAccountId) throw new LedgerError('cannot transfer to the same account');
  return [
    { transferId, accountId: fromAccountId, direction: 'debit', amount },
    { transferId, accountId: toAccountId, direction: 'credit', amount },
  ];
};

/** Account balance in minor units of one currency: credits minus debits (may be < 0 for the external account). */
export const balanceOf = (
  accountId: string,
  currency: Money['currency'],
  entries: readonly LedgerEntry[],
): bigint =>
  entries
    .filter((e) => e.accountId === accountId && e.amount.currency === currency)
    .reduce(
      (sum, e) => (e.direction === 'credit' ? sum + e.amount.amount : sum - e.amount.amount),
      0n,
    );

/** A user wallet cannot go negative; the external (PSP) account can. */
export const assertCanDebit = (kind: AccountKind, balance: bigint, amount: Money): void => {
  if (kind === 'external') return;
  if (balance < amount.amount) throw new InsufficientFundsError('insufficient funds');
};
