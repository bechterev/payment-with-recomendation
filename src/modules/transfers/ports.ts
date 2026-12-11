import type { AccountKind, LedgerEntry } from '../ledger/index.js';
import type { TransferStatus } from '../ledger/index.js';
import type { Currency, Money } from '../../shared/money.js';

export interface AccountRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: AccountKind;
  readonly currency: Currency;
}

export interface TransferRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amount: Money;
  readonly status: TransferStatus;
  readonly createdAt: Date;
}

export interface IdempotencyRecord {
  readonly ownerId: string;
  readonly key: string;
  readonly requestHash: string;
  readonly transferId: string;
}

/** Repositories bound to ONE database transaction. */
export interface Tx {
  readonly accounts: {
    get(id: string): Promise<AccountRecord | undefined>;
    /** Atomic conditional debit: a wallet is debited only if its balance covers the amount. */
    debit(account: AccountRecord, amount: Money): Promise<boolean>;
    credit(account: AccountRecord, amount: Money): Promise<void>;
  };
  readonly ledger: { append(entries: readonly LedgerEntry[]): Promise<void> };
  readonly transfers: {
    insert(transfer: TransferRecord): Promise<void>;
    get(id: string): Promise<TransferRecord | undefined>;
  };
  readonly idempotency: {
    find(ownerId: string, key: string): Promise<IdempotencyRecord | undefined>;
    /** Must throw DuplicateIdempotencyKeyError when (ownerId, key) already exists. */
    insert(record: IdempotencyRecord): Promise<void>;
  };
}

export interface UnitOfWork {
  /** Runs fn atomically: all effects commit together or none do. fn may be retried. */
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}
