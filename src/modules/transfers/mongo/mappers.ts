import { money } from '../../../shared/money.js';
import type { KycRequest, ReversalRequest, TransferKind, TransferRecord } from '../ports.js';
import type { KycRequestDoc, ReversalRequestDoc } from './collections.js';

export const toTransferRecord = (d: {
  _id: string;
  ownerId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  currency: 'EUR' | 'USD';
  status: TransferRecord['status'];
  createdAt: Date;
  kind?: TransferKind | undefined;
  relatedTransferId?: string | undefined;
  refundedMinor?: bigint | undefined;
  reason?: string | undefined;
}): TransferRecord => ({
  id: d._id,
  ownerId: d.ownerId,
  fromAccountId: d.fromAccountId,
  toAccountId: d.toAccountId,
  amount: money(d.amount, d.currency),
  status: d.status,
  createdAt: d.createdAt,
  ...(d.kind === undefined ? {} : { kind: d.kind }),
  ...(d.relatedTransferId === undefined ? {} : { relatedTransferId: d.relatedTransferId }),
  ...(d.refundedMinor === undefined ? {} : { refundedMinor: d.refundedMinor }),
  ...(d.reason === undefined ? {} : { reason: d.reason }),
});

export const toKycRequest = (d: KycRequestDoc): KycRequest => ({
  id: d._id,
  userId: d.userId,
  level: d.level,
  requestedBy: d.requestedBy,
  status: d.status,
  createdAt: d.createdAt,
  ...(d.decidedBy === undefined ? {} : { decidedBy: d.decidedBy }),
  ...(d.decidedAt === undefined ? {} : { decidedAt: d.decidedAt }),
  ...(d.note === undefined ? {} : { note: d.note }),
});

export const toReversalRequest = (d: ReversalRequestDoc): ReversalRequest => ({
  id: d._id,
  transferId: d.transferId,
  reason: d.reason,
  requestedBy: d.requestedBy,
  status: d.status,
  createdAt: d.createdAt,
  ...(d.decidedBy === undefined ? {} : { decidedBy: d.decidedBy }),
  ...(d.decidedAt === undefined ? {} : { decidedAt: d.decidedAt }),
  ...(d.reversalTransferId === undefined ? {} : { reversalTransferId: d.reversalTransferId }),
  ...(d.note === undefined ? {} : { note: d.note }),
});
