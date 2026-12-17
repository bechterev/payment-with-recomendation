import { createHash } from 'node:crypto';
import type { Clock } from '../../shared/clock.js';
import type { Money } from '../../shared/money.js';
import { buildTransferEntries, InsufficientFundsError, transition } from '../ledger/index.js';
import {
  AlreadyReversedError,
  CurrencyMismatchError,
  DuplicateIdempotencyKeyError,
  IdempotencyConflictError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  TransferNotFoundError,
} from './errors.js';
import type { AccountRecord, TransferRecord, Tx, UnitOfWork } from './ports.js';
import { PSP_OWNER } from './topup-service.js';
import type { TransferResult } from './transfer-service.js';

export interface AdjustmentDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  readonly newId: () => string;
}

export interface RefundCommand {
  /** The authenticated caller: must own the account that received the payment. */
  readonly ownerId: string;
  readonly idempotencyKey: string;
  readonly transferId: string;
  /** Omitted = everything that is left to refund. */
  readonly amount?: Money;
}

export interface ReversalCommand {
  /** The authenticated operator (the caller's role is checked at the HTTP edge). */
  readonly operatorId: string;
  readonly idempotencyKey: string;
  readonly transferId: string;
  readonly reason: string;
}

const hash = (parts: readonly unknown[]): string =>
  createHash('sha256')
    .update(JSON.stringify(parts, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)))
    .digest('hex');

const isPayment = (t: TransferRecord): boolean => t.kind === undefined || t.kind === 'payment';

/**
 * Both corrections are new ledger transfers in the opposite direction; nothing already written is
 * changed or deleted. The original keeps its entries and only its bookkeeping fields move
 * (refunded total, or status "reversed"), each through one atomic conditional write.
 */
abstract class Adjustment {
  constructor(protected readonly deps: AdjustmentDeps) {}

  protected async run(
    ownerId: string,
    key: string,
    requestHash: string,
    body: (tx: Tx, transferId: string) => Promise<TransferRecord>,
  ): Promise<TransferResult> {
    const attempt = (): Promise<TransferResult> =>
      this.deps.uow.run(async (tx) => {
        const prior = await tx.idempotency.find(ownerId, key);
        if (prior) {
          if (prior.requestHash !== requestHash) throw new IdempotencyConflictError();
          const stored = await tx.transfers.get(prior.transferId);
          if (!stored)
            throw new Error(`idempotency record points to missing transfer ${prior.transferId}`);
          return { transfer: stored, replayed: true };
        }
        const transferId = this.deps.newId();
        await tx.idempotency.insert({ ownerId, key, requestHash, transferId });
        return { transfer: await body(tx, transferId), replayed: false };
      });
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof DuplicateIdempotencyKeyError)) throw error;
      // A concurrent request with the same key committed first: run again and replay its result.
      return attempt();
    }
  }

  /** Moves `amount` from `from` to `to` and records it as a new transfer. */
  protected async settle(
    tx: Tx,
    record: Omit<
      TransferRecord,
      'fromAccountId' | 'toAccountId' | 'amount' | 'status' | 'createdAt'
    >,
    from: AccountRecord,
    to: AccountRecord,
    amount: Money,
    options: { readonly allowOverdraft?: boolean } = {},
  ): Promise<TransferRecord> {
    const entries = buildTransferEntries(record.id, from.id, to.id, amount);
    if (!(await tx.accounts.debit(from, amount, options))) {
      throw new InsufficientFundsError('insufficient funds');
    }
    await tx.accounts.credit(to, amount);
    await tx.ledger.append(entries);
    const transfer: TransferRecord = {
      ...record,
      fromAccountId: from.id,
      toAccountId: to.id,
      amount,
      status: transition('created', 'complete'),
      createdAt: this.deps.clock.now(),
    };
    await tx.transfers.insert(transfer);
    return transfer;
  }
}

/** The recipient of a payment sends all or part of it back to the payer. */
export class RefundService extends Adjustment {
  async execute(command: RefundCommand): Promise<TransferResult> {
    const requestHash = hash([
      'refund',
      command.transferId,
      command.amount?.amount ?? null,
      command.amount?.currency ?? null,
    ]);
    return this.run(command.ownerId, command.idempotencyKey, requestHash, async (tx, id) => {
      const original = await tx.transfers.get(command.transferId);
      const recipient = original && (await tx.accounts.get(original.toAccountId));
      // Same error for "missing" and "not yours".
      if (!original || recipient?.ownerId !== command.ownerId) throw new TransferNotFoundError();
      const payer = await tx.accounts.get(original.fromAccountId);
      // Only a payment from a wallet can be refunded to it. A provider top-up would send money out
      // of the system, which is a payout and not a refund.
      if (!isPayment(original) || original.status !== 'completed' || payer?.kind !== 'wallet') {
        throw new NotRefundableError();
      }

      const left = original.amount.amount - (original.refundedMinor ?? 0n);
      const amount = command.amount ?? { amount: left, currency: original.amount.currency };
      if (amount.currency !== original.amount.currency) {
        throw new CurrencyMismatchError(`refund must be in ${original.amount.currency}`);
      }
      if (amount.amount > left || left === 0n) throw new RefundTooLargeError();
      if (amount.amount > 0n && !(await tx.transfers.addRefunded(original.id, amount.amount))) {
        throw new RefundTooLargeError();
      }
      return this.settle(
        tx,
        { id, ownerId: command.ownerId, kind: 'refund', relatedTransferId: original.id },
        recipient,
        payer,
        amount,
      );
    });
  }
}

/** An operator undoes a whole completed payment (a mistake, a duplicate, a chargeback). */
export class ReversalService extends Adjustment {
  async execute(command: ReversalCommand): Promise<TransferResult> {
    const requestHash = hash(['reversal', command.transferId, command.reason]);
    return this.run(command.operatorId, command.idempotencyKey, requestHash, (tx, id) =>
      this.reverseIn(tx, {
        id,
        operatorId: command.operatorId,
        transferId: command.transferId,
        reason: command.reason,
      }),
    );
  }

  /** Whether a payment may still be reversed (the same rules `reverseIn` enforces). Throws if not. */
  async assertReversible(tx: Tx, transferId: string): Promise<TransferRecord> {
    const original = await tx.transfers.get(transferId);
    if (!original) throw new TransferNotFoundError();
    if (
      !isPayment(original) ||
      original.status !== 'completed' ||
      (original.refundedMinor ?? 0n) > 0n
    ) {
      throw new NotReversibleError();
    }
    return original;
  }

  /** The reversal itself, inside the caller's transaction. */
  async reverseIn(
    tx: Tx,
    command: { id: string; operatorId: string; transferId: string; reason: string },
  ): Promise<TransferRecord> {
    const original = await this.assertReversible(tx, command.transferId);
    const payer = await tx.accounts.get(original.fromAccountId);
    const recipient = await tx.accounts.get(original.toAccountId);
    if (!payer || !recipient)
      throw new Error(`transfer ${original.id} points to a missing account`);
    if (!(await tx.transfers.markReversed(original.id))) throw new NotReversibleError();
    return this.settle(
      tx,
      {
        id: command.id,
        ownerId: command.operatorId,
        kind: 'reversal',
        relatedTransferId: original.id,
        reason: command.reason,
      },
      recipient,
      payer,
      original.amount,
    );
  }
}

export interface ChargebackCommand {
  /** The provider's id of the chargeback event: the deduplication key. */
  readonly eventId: string;
  /** The provider's id of the payment event that credited the wallet (the top-up's idempotency key). */
  readonly paymentEventId: string;
  readonly amount: Money;
}

/**
 * The provider took a card payment back from us (a dispute the cardholder won): the money credited
 * to a wallet by a top-up is withdrawn again. It is a new transfer wallet -> provider account; the
 * top-up keeps its entries and only counts how much was charged back (the same atomic cap as refunds).
 *
 * Unlike every other debit the wallet may go below zero: the provider takes the money whether or not
 * the user still has it, and the ledger has to show that. A negative wallet cannot pay (its
 * conditional debits fail) until it is topped up again.
 */
export class ChargebackService extends Adjustment {
  async execute(command: ChargebackCommand): Promise<TransferResult> {
    const requestHash = hash([
      'chargeback',
      command.paymentEventId,
      command.amount.amount,
      command.amount.currency,
    ]);
    // A different key space from payment events, so a chargeback id can never collide with a top-up id.
    return this.run(PSP_OWNER, `chargeback:${command.eventId}`, requestHash, async (tx, id) => {
      const topUpRecord = await tx.idempotency.find(PSP_OWNER, command.paymentEventId);
      const original = topUpRecord && (await tx.transfers.get(topUpRecord.transferId));
      // Events can arrive out of order: the provider retries until the payment is known here.
      if (!original) throw new TransferNotFoundError();
      // An operator may have undone the top-up by hand already: the provider's event is then no news.
      if (original.status === 'reversed') throw new AlreadyReversedError();
      const source = await tx.accounts.get(original.fromAccountId);
      const wallet = await tx.accounts.get(original.toAccountId);
      if (
        !isPayment(original) ||
        original.status !== 'completed' ||
        source?.ownerId !== PSP_OWNER
      ) {
        throw new NotRefundableError();
      }
      // Only money that reached a user's wallet can be taken back from it.
      if (wallet?.kind !== 'wallet') throw new NotRefundableError();
      if (command.amount.currency !== original.amount.currency) {
        throw new CurrencyMismatchError(`chargeback must be in ${original.amount.currency}`);
      }
      const left = original.amount.amount - (original.refundedMinor ?? 0n);
      if (command.amount.amount > left) throw new RefundTooLargeError();
      if (!(await tx.transfers.addRefunded(original.id, command.amount.amount))) {
        throw new RefundTooLargeError();
      }
      return this.settle(
        tx,
        { id, ownerId: PSP_OWNER, kind: 'chargeback', relatedTransferId: original.id },
        wallet,
        source,
        command.amount,
        { allowOverdraft: true },
      );
    });
  }
}
