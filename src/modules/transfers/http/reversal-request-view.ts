import type { ReversalRequest } from '../ports.js';

export interface ReversalRequestView {
  readonly id: string;
  readonly transferId: string;
  readonly reason: string;
  readonly requestedBy: string;
  readonly status: string;
  readonly createdAt: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
  /** The reversal transfer, once approved. */
  readonly reversalTransferId?: string;
  readonly note?: string;
}

export const toReversalRequestView = (r: ReversalRequest): ReversalRequestView => ({
  id: r.id,
  transferId: r.transferId,
  reason: r.reason,
  requestedBy: r.requestedBy,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  ...(r.decidedBy === undefined ? {} : { decidedBy: r.decidedBy }),
  ...(r.decidedAt === undefined ? {} : { decidedAt: r.decidedAt.toISOString() }),
  ...(r.reversalTransferId === undefined ? {} : { reversalTransferId: r.reversalTransferId }),
  ...(r.note === undefined ? {} : { note: r.note }),
});
