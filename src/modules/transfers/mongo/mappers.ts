import { money } from '../../../shared/money.js';
import type { TransferKind, TransferRecord } from '../ports.js';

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
