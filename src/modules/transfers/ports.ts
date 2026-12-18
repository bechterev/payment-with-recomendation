import type { AccountKind, LedgerEntry } from '../ledger/index.js';
import type { TransferStatus } from '../ledger/index.js';
import type { Currency, Money } from '../../shared/money.js';

export interface AccountRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: AccountKind;
  readonly currency: Currency;
  /** Public account number (see account-number.ts). Only user wallets have one; provider accounts do not. */
  readonly number?: string;
}

/** What a transfer is. Missing means an ordinary payment (records written before refunds existed). */
export type TransferKind = 'payment' | 'refund' | 'reversal' | 'chargeback';

export interface TransferRecord {
  readonly id: string;
  /** Who started it: the payer, the refunding recipient, the operator who reversed it, or the provider (chargeback). */
  readonly ownerId: string;
  readonly kind?: TransferKind;
  /** For a refund, a reversal or a chargeback: the payment it corrects. */
  readonly relatedTransferId?: string;
  /** For a payment: how much has been refunded so far (minor units; missing means none). */
  readonly refundedMinor?: bigint;
  /** Why an operator reversed it. */
  readonly reason?: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amount: Money;
  readonly status: TransferStatus;
  readonly createdAt: Date;
}

/** How far a user was verified (KYC). Everyone starts at `none`. */
export type KycLevel = 'none' | 'basic' | 'full';

/** What a level may send, in minor units of the payment's currency. A missing limit means none. */
export interface KycRule {
  readonly perTransferMinor?: bigint;
  readonly dailySendMinor?: bigint;
}
/** Every level has a rule, so that a forgotten level cannot mean "unlimited" by accident. */
export type KycPolicy = Readonly<Record<KycLevel, KycRule>>;

export interface KycRecord {
  readonly userId: string;
  readonly level: KycLevel;
  readonly setBy: string;
  readonly setAt: Date;
}

export type KycRequestStatus = 'pending' | 'approved' | 'rejected';

/** An operator asks to raise a user's level; a different operator decides (ADR 0024). Never deleted. */
export interface KycRequest {
  readonly id: string;
  readonly userId: string;
  /** The level asked for. */
  readonly level: KycLevel;
  readonly requestedBy: string;
  readonly status: KycRequestStatus;
  readonly createdAt: Date;
  readonly decidedBy?: string;
  readonly decidedAt?: Date;
  readonly note?: string;
}

export interface KycDecision {
  readonly status: 'approved' | 'rejected';
  readonly decidedBy: string;
  readonly decidedAt: Date;
  readonly note?: string;
}

export type ReversalRequestStatus = 'pending' | 'approved' | 'rejected';

/**
 * An operator asked to undo a payment; a different operator decides. The record is never deleted and
 * only ever changes from pending to decided, so it is also the audit trail of the decision.
 */
export interface ReversalRequest {
  readonly id: string;
  readonly transferId: string;
  readonly reason: string;
  readonly requestedBy: string;
  readonly status: ReversalRequestStatus;
  readonly createdAt: Date;
  readonly decidedBy?: string;
  readonly decidedAt?: Date;
  /** The reversal transfer, once approved. */
  readonly reversalTransferId?: string;
  /** Why it was rejected. */
  readonly note?: string;
}

export interface ReversalDecision {
  readonly status: 'approved' | 'rejected';
  readonly decidedBy: string;
  readonly decidedAt: Date;
  readonly reversalTransferId?: string;
  readonly note?: string;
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
    /**
     * Atomic conditional debit: a wallet is debited only if its balance covers the amount.
     * `allowOverdraft` lifts that condition (a chargeback takes the money whether or not it is still
     * there); it is for the provider taking money back, never for a user's own payment.
     * `reserve` raises it: the balance must cover the amount PLUS the reserve (funds on hold).
     */
    debit(
      account: AccountRecord,
      amount: Money,
      options?: { readonly allowOverdraft?: boolean; readonly reserve?: bigint },
    ): Promise<boolean>;
    credit(account: AccountRecord, amount: Money): Promise<void>;
  };
  readonly ledger: { append(entries: readonly LedgerEntry[]): Promise<void> };
  readonly transfers: {
    insert(transfer: TransferRecord): Promise<void>;
    get(id: string): Promise<TransferRecord | undefined>;
    /**
     * Atomically adds to the refunded total of a completed payment, only if the total stays within
     * the payment amount. Returns false (and changes nothing) otherwise.
     */
    addRefunded(id: string, amount: bigint): Promise<boolean>;
    /**
     * Atomically marks a completed payment without refunds as reversed.
     * Returns false (and changes nothing) if it is in any other state.
     */
    markReversed(id: string): Promise<boolean>;
    /**
     * Provider top-ups into this wallet that are newer than `since` (strictly), ordinary payments
     * only: what a wallet received from the provider recently, with how much was already taken back.
     */
    recentTopUps(walletId: string, since: Date): Promise<readonly TransferRecord[]>;
  };
  readonly reversalRequests: {
    /** Must throw ReversalAlreadyRequestedError when the payment already has a pending request. */
    insert(request: ReversalRequest): Promise<void>;
    get(id: string): Promise<ReversalRequest | undefined>;
    findPendingForTransfer(transferId: string): Promise<ReversalRequest | undefined>;
    /** Newest first. */
    list(
      status: ReversalRequestStatus | undefined,
      limit: number,
    ): Promise<readonly ReversalRequest[]>;
    /** Atomically decides a request that is still pending. Returns false (changing nothing) otherwise. */
    decide(id: string, decision: ReversalDecision): Promise<boolean>;
  };
  readonly kycRequests: {
    /** Must throw KycRequestPendingError when the user already has a pending request. */
    insert(request: KycRequest): Promise<void>;
    get(id: string): Promise<KycRequest | undefined>;
    pendingForUser(userId: string): Promise<KycRequest | undefined>;
    /** Newest first. */
    list(status: KycRequestStatus | undefined, limit: number): Promise<readonly KycRequest[]>;
    /** Atomically decides a request that is still pending. Returns false (changing nothing) otherwise. */
    decide(id: string, decision: KycDecision): Promise<boolean>;
  };
  readonly kyc: {
    /** `none` for a user nobody has verified. */
    level(userId: string): Promise<KycLevel>;
    get(userId: string): Promise<KycRecord | undefined>;
    set(record: KycRecord): Promise<void>;
    /**
     * Adds `amount` to what this user sent in this currency on this UTC day, only if the total stays
     * within `limit`. One atomic step, so two payments at once cannot both pass. False changes nothing.
     */
    spend(
      userId: string,
      currency: Currency,
      day: number,
      amount: bigint,
      limit: bigint,
    ): Promise<boolean>;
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

export interface NewAccount extends AccountRecord {
  readonly createdAt: Date;
}

/** Read model of an account, including its cached balance (minor units; external accounts may be negative, and so may a wallet after a chargeback). */
export interface AccountView extends AccountRecord {
  readonly balance: bigint;
  readonly createdAt: Date;
}

/** Account storage outside of money transactions. */
export interface AccountRepository {
  /** New accounts start with a zero balance. Must throw DuplicateWalletError for a second wallet of the same owner and currency. */
  insert(account: NewAccount): Promise<void>;
  findById(id: string): Promise<AccountView | undefined>;
  /** Exact match on the plain twelve digits. */
  findByNumber(number: string): Promise<AccountView | undefined>;
  findWallet(ownerId: string, currency: Currency): Promise<AccountView | undefined>;
  listByOwner(ownerId: string): Promise<AccountView[]>;
}

/** Display names, one per user. Kept apart from accounts: a name belongs to a person, not to a wallet. */
export interface ProfileRepository {
  get(ownerId: string): Promise<string | undefined>;
  /** Replaces any earlier name. The name is already validated (see profile.ts). */
  set(ownerId: string, displayName: string): Promise<void>;
}

/** Position in the history order (newest first): everything strictly after it is "older". */
export interface HistoryCursor {
  readonly createdAt: Date;
  readonly id: string;
}

/** Read-only view over transfers, outside money transactions. */
export interface TransferHistoryRepository {
  /**
   * Transfers where the account is sender or receiver, ordered by (createdAt desc, id desc).
   * With `before`, returns only transfers strictly older than that position.
   */
  listForAccount(
    accountId: string,
    query: { readonly limit: number; readonly before?: HistoryCursor | undefined },
  ): Promise<TransferRecord[]>;
}
