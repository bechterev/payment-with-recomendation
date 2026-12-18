import type { Collection, Db } from 'mongodb';
import type { Currency } from '../../../shared/money.js';
import type { AccountKind, Direction, TransferStatus } from '../../ledger/index.js';
import type { RiskBucket, RiskCaseStatus } from '../risk/types.js';
import type { KycLevel, KycRequestStatus, ReversalRequestStatus, TransferKind } from '../ports.js';

export interface AccountDoc {
  _id: string;
  ownerId: string;
  kind: AccountKind;
  currency: Currency;
  /** Public account number; wallets only. Unique (partial index). */
  number?: string;
  /** Cached balance in minor units; the conditional $inc on it is what prevents overdrafts. */
  balance: bigint;
  createdAt: Date;
}
export interface LedgerEntryDoc {
  transferId: string;
  accountId: string;
  direction: Direction;
  amount: bigint;
  currency: Currency;
}
export interface TransferDoc {
  _id: string;
  ownerId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  currency: Currency;
  status: TransferStatus;
  createdAt: Date;
  /** Absent on payments written before refunds existed. */
  kind?: TransferKind;
  relatedTransferId?: string;
  refundedMinor?: bigint;
  reason?: string;
}
export interface ProfileDoc {
  /** The user id. */
  _id: string;
  displayName: string;
  updatedAt: Date;
}
export interface ReversalRequestDoc {
  _id: string;
  transferId: string;
  reason: string;
  requestedBy: string;
  status: ReversalRequestStatus;
  createdAt: Date;
  decidedBy?: string;
  decidedAt?: Date;
  reversalTransferId?: string;
  note?: string;
}
export interface IdempotencyDoc {
  ownerId: string;
  key: string;
  requestHash: string;
  transferId: string;
}

export interface KycDoc {
  /** The user id. */
  _id: string;
  level: KycLevel;
  setBy: string;
  setAt: Date;
}
export interface KycRequestDoc {
  _id: string;
  userId: string;
  level: KycLevel;
  requestedBy: string;
  status: KycRequestStatus;
  createdAt: Date;
  decidedBy?: string;
  decidedAt?: Date;
  note?: string;
}
/** One risk assessment per payment and rules version (ADR 0027). */
export interface RiskAssessmentDoc {
  /** `<transferId>:<rulesVersion>` */
  _id: string;
  transferId: string;
  userId: string;
  currency: Currency;
  score: number;
  bucket: RiskBucket;
  reasons: { code: string; weight: number; evidence: Record<string, string | number | boolean> }[];
  features: Record<string, string | number | boolean>;
  rulesVersion: string;
  paramsHash: string;
  computedAt: Date;
}
/** One review case per flagged payment; its `_id` is the payment's id (ADR 0028). */
export interface RiskCaseDoc {
  _id: string;
  userId: string;
  score: number;
  bucket: RiskBucket;
  rulesVersion: string;
  status: RiskCaseStatus;
  openedAt: Date;
  decidedBy?: string;
  decidedAt?: Date;
  note?: string;
}
/** What a user sent on one UTC day in one currency; MongoDB deletes it two days after the day ends. */
export interface KycUsageDoc {
  /** JSON of [userId, currency, day]. */
  _id: string;
  sent: bigint;
  expiresAt: Date;
}

export interface Collections {
  readonly accounts: Collection<AccountDoc>;
  readonly ledgerEntries: Collection<LedgerEntryDoc>;
  readonly transfers: Collection<TransferDoc>;
  readonly idempotency: Collection<IdempotencyDoc>;
  readonly profiles: Collection<ProfileDoc>;
  readonly reversalRequests: Collection<ReversalRequestDoc>;
  readonly kyc: Collection<KycDoc>;
  readonly kycRequests: Collection<KycRequestDoc>;
  readonly kycUsage: Collection<KycUsageDoc>;
  readonly riskAssessments: Collection<RiskAssessmentDoc>;
  readonly riskCases: Collection<RiskCaseDoc>;
}

export const collectionsOf = (db: Db): Collections => ({
  accounts: db.collection<AccountDoc>('accounts'),
  ledgerEntries: db.collection<LedgerEntryDoc>('ledger_entries'),
  transfers: db.collection<TransferDoc>('transfers'),
  idempotency: db.collection<IdempotencyDoc>('idempotency_keys'),
  profiles: db.collection<ProfileDoc>('profiles'),
  reversalRequests: db.collection<ReversalRequestDoc>('reversal_requests'),
  kyc: db.collection<KycDoc>('kyc_levels'),
  kycRequests: db.collection<KycRequestDoc>('kyc_requests'),
  kycUsage: db.collection<KycUsageDoc>('kyc_usage'),
  riskAssessments: db.collection<RiskAssessmentDoc>('risk_assessments'),
  riskCases: db.collection<RiskCaseDoc>('risk_cases'),
});
