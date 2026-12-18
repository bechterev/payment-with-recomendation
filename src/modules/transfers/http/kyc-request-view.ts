import type { KycRequest } from '../ports.js';

export interface KycRequestView {
  readonly id: string;
  readonly userId: string;
  readonly level: string;
  readonly requestedBy: string;
  readonly status: string;
  readonly createdAt: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
  readonly note?: string;
}

export const toKycRequestView = (r: KycRequest): KycRequestView => ({
  id: r.id,
  userId: r.userId,
  level: r.level,
  requestedBy: r.requestedBy,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  ...(r.decidedBy === undefined ? {} : { decidedBy: r.decidedBy }),
  ...(r.decidedAt === undefined ? {} : { decidedAt: r.decidedAt.toISOString() }),
  ...(r.note === undefined ? {} : { note: r.note }),
});
