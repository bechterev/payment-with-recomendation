import { createHash } from 'node:crypto';
import type { Clock } from '../../shared/clock.js';
import type { Money } from '../../shared/money.js';
import { buildTransferEntries, InsufficientFundsError, transition } from '../ledger/index.js';
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  DuplicateIdempotencyKeyError,
  IdempotencyConflictError,
} from './errors.js';
import { enforceKyc } from './kyc.js';
import type { AccountRecord, KycPolicy, TransferRecord, Tx, UnitOfWork } from './ports.js';

export interface TransferCommand {
  /** Authenticated caller, injected by the server (never taken from user or model input). */
  readonly ownerId: string;
  readonly idempotencyKey: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amount: Money;
  /** The destination must be a user wallet (set for provider top-ups); otherwise the transfer is refused. */
  readonly toMustBeWallet?: boolean;
}

export interface TransferResult {
  readonly transfer: TransferRecord;
  readonly replayed: boolean;
}

export interface TransferDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  readonly newId: () => string;
  /**
   * How long money that arrived from the provider cannot be spent (milliseconds; missing or 0 = no
   * hold). Limits what a chargeback can cost: see ADR 0017.
   */
  readonly holdMs?: number;
  /**
   * How much of the money on hold a wallet may spend anyway (minor units; missing or 0 = none). It
   * caps what one user can take out of fresh top-ups before a chargeback: see ADR 0019.
   */
  readonly holdAllowance?: bigint;
  /** Limits per verification level on what a user sends (missing = no KYC limits), ADR 0023. */
  readonly kyc?: KycPolicy;
  /**
   * Told about each payment after it was committed (not about a replay). It cannot change the
   * payment: whatever it throws is dropped. Used to assess risk in the shadow (ADR 0027).
   */
  readonly onCompleted?: (transfer: TransferRecord) => Promise<void>;
}

const hashRequest = (c: TransferCommand): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        c.fromAccountId,
        c.toAccountId,
        c.amount.amount.toString(),
        c.amount.currency,
      ]),
    )
    .digest('hex');

export class TransferService {
  constructor(private readonly deps: TransferDeps) {}

  async execute(command: TransferCommand): Promise<TransferResult> {
    const result = await this.commit(command);
    if (!result.replayed) await this.announce(result.transfer);
    return result;
  }

  /**
   * Whether this caller's key already belongs to a transfer, that is, whether the money of that request
   * has moved. Reads only. For callers that must not take their own bookkeeping as the truth.
   */
  async wasExecuted(ownerId: string, idempotencyKey: string): Promise<boolean> {
    return this.deps.uow.run(
      async (tx) => (await tx.idempotency.find(ownerId, idempotencyKey)) !== undefined,
    );
  }

  private async commit(command: TransferCommand): Promise<TransferResult> {
    try {
      return await this.deps.uow.run((tx) => this.executeIn(tx, command));
    } catch (error) {
      if (!(error instanceof DuplicateIdempotencyKeyError)) throw error;
      // A concurrent request with the same key committed first: run again and replay its result.
      return this.deps.uow.run((tx) => this.executeIn(tx, command));
    }
  }

  private async announce(transfer: TransferRecord): Promise<void> {
    try {
      await this.deps.onCompleted?.(transfer);
    } catch {
      // The money has moved: an observer's failure must not turn that into an error for the caller.
    }
  }

  private async executeIn(tx: Tx, command: TransferCommand): Promise<TransferResult> {
    const requestHash = hashRequest(command);
    const prior = await tx.idempotency.find(command.ownerId, command.idempotencyKey);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new IdempotencyConflictError();
      const stored = await tx.transfers.get(prior.transferId);
      if (!stored)
        throw new Error(`idempotency record points to missing transfer ${prior.transferId}`);
      return { transfer: stored, replayed: true };
    }

    const transferId = this.deps.newId();
    // Reserve the key first so a concurrent duplicate fails fast, before any money moves.
    await tx.idempotency.insert({
      ownerId: command.ownerId,
      key: command.idempotencyKey,
      requestHash,
      transferId,
    });

    const from = await tx.accounts.get(command.fromAccountId);
    // Same error for "missing" and "not yours": do not reveal other users' accounts.
    if (!from || from.ownerId !== command.ownerId)
      throw new AccountNotFoundError(command.fromAccountId);
    const to = await tx.accounts.get(command.toAccountId);
    if (!to || (command.toMustBeWallet === true && to.kind !== 'wallet')) {
      throw new AccountNotFoundError(command.toAccountId);
    }
    const currency = command.amount.currency;
    if (from.currency !== currency || to.currency !== currency) {
      throw new CurrencyMismatchError(`accounts and amount must all use ${currency}`);
    }

    const entries = buildTransferEntries(transferId, from.id, to.id, command.amount);
    // Only a user paying from their own wallet is limited; the provider's top-ups are not.
    if (this.deps.kyc !== undefined && from.kind === 'wallet') {
      await enforceKyc(tx, this.deps.kyc, this.deps.clock.now(), {
        userId: from.ownerId,
        currency,
        amount: command.amount.amount,
      });
    }
    const onHold = await this.heldFunds(tx, from);
    if (!(await tx.accounts.debit(from, command.amount, { reserve: onHold }))) {
      throw new InsufficientFundsError(
        onHold > 0n ? 'insufficient funds (recent top-ups are on hold)' : 'insufficient funds',
      );
    }
    await tx.accounts.credit(to, command.amount);
    await tx.ledger.append(entries);

    const transfer: TransferRecord = {
      id: transferId,
      ownerId: command.ownerId,
      fromAccountId: from.id,
      toAccountId: to.id,
      amount: command.amount,
      status: transition('created', 'complete'),
      createdAt: this.deps.clock.now(),
    };
    await tx.transfers.insert(transfer);
    return { transfer, replayed: false };
  }

  /**
   * What the wallet received from the provider less than `holdMs` ago and the provider has not taken
   * back. A payment must leave at least that much in the wallet. Reading it here and debiting in the
   * same transaction is safe: a top-up arriving in between only raises the hold.
   */
  private async heldFunds(tx: Tx, from: AccountRecord): Promise<bigint> {
    const holdMs = this.deps.holdMs ?? 0;
    if (holdMs <= 0 || from.kind !== 'wallet') return 0n;
    const since = new Date(this.deps.clock.now().getTime() - holdMs);
    const recent = await tx.transfers.recentTopUps(from.id, since);
    const held = recent.reduce((sum, t) => sum + t.amount.amount - (t.refundedMinor ?? 0n), 0n);
    const allowance = this.deps.holdAllowance ?? 0n;
    return held > allowance ? held - allowance : 0n;
  }
}
