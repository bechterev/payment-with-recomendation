import { money } from '../../../shared/money.js';
import type { TransferRecord } from '../ports.js';

export const toTransferRecord = (d: {
  _id: string;
  ownerId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  currency: 'EUR' | 'USD';
  status: TransferRecord['status'];
  createdAt: Date;
}): TransferRecord => ({
  id: d._id,
  ownerId: d.ownerId,
  fromAccountId: d.fromAccountId,
  toAccountId: d.toAccountId,
  amount: money(d.amount, d.currency),
  status: d.status,
  createdAt: d.createdAt,
});
