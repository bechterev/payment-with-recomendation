import { createHash } from 'node:crypto';
import { ReversalService, type AdjustmentDeps } from './adjustments.js';
import {
  DuplicateIdempotencyKeyError,
  IdempotencyConflictError,
  ReversalAlreadyRequestedError,
  ReversalRequestDecidedError,
  ReversalRequestNotFoundError,
  SameOperatorError,
} from './errors.js';
import type { ReversalRequest, ReversalRequestStatus, TransferRecord } from './ports.js';

export interface ReversalRequestCommand {
  /** The authenticated operator who asks. */
  readonly operatorId: string;
  readonly idempotencyKey: string;
  readonly transferId: string;
  readonly reason: string;
}

const hash = (parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** The most requests a list call returns. */
export const LIST_LIMIT = 50;

/**
 * Four eyes for reversals. One operator ASKS (nothing moves), a DIFFERENT operator approves or
 * rejects. Approval and the reversal happen in one transaction: either the request is approved and
 * the money is back, or the request is still pending and nothing changed. The request is never
 * deleted and is only decided once, so it doubles as the audit record (who asked, who decided, when,
 * why, which reversal followed).
 */
export class ReversalRequestService {
  private readonly reversals: ReversalService;

  constructor(private readonly deps: AdjustmentDeps) {
    this.reversals = new ReversalService(deps);
  }

  async request(
    command: ReversalRequestCommand,
  ): Promise<{ request: ReversalRequest; replayed: boolean }> {
    const attempt = (): Promise<{ request: ReversalRequest; replayed: boolean }> =>
      this.deps.uow.run(async (tx) => {
        const requestHash = hash(['reversal-request', command.transferId, command.reason]);
        const prior = await tx.idempotency.find(command.operatorId, command.idempotencyKey);
        if (prior) {
          if (prior.requestHash !== requestHash) throw new IdempotencyConflictError();
          // For a request the idempotency record's "transferId" holds the request id.
          const stored = await tx.reversalRequests.get(prior.transferId);
          if (!stored)
            throw new Error(`idempotency record points to missing request ${prior.transferId}`);
          return { request: stored, replayed: true };
        }
        // Fail early with a clear error; approving re-checks it in its own transaction.
        await this.reversals.assertReversible(tx, command.transferId);
        if (await tx.reversalRequests.findPendingForTransfer(command.transferId)) {
          throw new ReversalAlreadyRequestedError();
        }
        const request: ReversalRequest = {
          id: this.deps.newId(),
          transferId: command.transferId,
          reason: command.reason,
          requestedBy: command.operatorId,
          status: 'pending',
          createdAt: this.deps.clock.now(),
        };
        await tx.idempotency.insert({
          ownerId: command.operatorId,
          key: command.idempotencyKey,
          requestHash,
          transferId: request.id,
        });
        await tx.reversalRequests.insert(request);
        return { request, replayed: false };
      });
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof DuplicateIdempotencyKeyError)) throw error;
      return attempt(); // a concurrent request with the same key committed first: replay it
    }
  }

  /** Approving twice as the same operator is a replay; anyone else after the decision is refused. */
  async approve(command: {
    readonly operatorId: string;
    readonly requestId: string;
  }): Promise<{ request: ReversalRequest; transfer: TransferRecord; replayed: boolean }> {
    return this.deps.uow.run(async (tx) => {
      const found = await tx.reversalRequests.get(command.requestId);
      if (!found) throw new ReversalRequestNotFoundError();
      if (found.status !== 'pending') {
        const reversalId = found.reversalTransferId;
        if (found.status === 'approved' && found.decidedBy === command.operatorId && reversalId) {
          const transfer = await tx.transfers.get(reversalId);
          if (transfer) return { request: found, transfer, replayed: true };
        }
        throw new ReversalRequestDecidedError();
      }
      if (found.requestedBy === command.operatorId) throw new SameOperatorError();

      const reversalId = this.deps.newId();
      const decision = {
        status: 'approved',
        decidedBy: command.operatorId,
        decidedAt: this.deps.clock.now(),
        reversalTransferId: reversalId,
      } as const;
      // First the conditional decision, so of two operators approving at once only one goes on.
      if (!(await tx.reversalRequests.decide(found.id, decision))) {
        throw new ReversalRequestDecidedError();
      }
      const transfer = await this.reversals.reverseIn(tx, {
        id: reversalId,
        operatorId: command.operatorId,
        transferId: found.transferId,
        reason: found.reason,
      });
      return { request: { ...found, ...decision }, transfer, replayed: false };
    });
  }

  async reject(command: {
    readonly operatorId: string;
    readonly requestId: string;
    readonly note?: string;
  }): Promise<ReversalRequest> {
    return this.deps.uow.run(async (tx) => {
      const found = await tx.reversalRequests.get(command.requestId);
      if (!found) throw new ReversalRequestNotFoundError();
      const decision = {
        status: 'rejected',
        decidedBy: command.operatorId,
        decidedAt: this.deps.clock.now(),
        ...(command.note === undefined ? {} : { note: command.note }),
      } as const;
      if (!(await tx.reversalRequests.decide(found.id, decision))) {
        throw new ReversalRequestDecidedError();
      }
      return { ...found, ...decision };
    });
  }

  list(status: ReversalRequestStatus | undefined): Promise<readonly ReversalRequest[]> {
    return this.deps.uow.run((tx) => tx.reversalRequests.list(status, LIST_LIMIT));
  }
}
