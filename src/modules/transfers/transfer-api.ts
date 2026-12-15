import type { Money } from '../../shared/money.js';
import { AccountNotFoundError } from './errors.js';
import type { AccountRepository, TransferRecord } from './ports.js';
import type { TransferService } from './transfer-service.js';

export interface SendCommand {
  /** Authenticated caller, injected by the server. */
  readonly ownerId: string;
  readonly idempotencyKey: string;
  readonly fromAccountId: string;
  /** Plain twelve digits, already checked by parseAccountNumber. */
  readonly toAccountNumber: string;
  readonly amount: Money;
}

export interface SendResult {
  readonly transfer: TransferRecord;
  readonly replayed: boolean;
}

/**
 * The public way to pay: the recipient is named by the account number a person gives to another,
 * never by an internal id. The ledger underneath still works with ids.
 */
export class TransferApi {
  constructor(
    private readonly deps: {
      readonly transfers: TransferService;
      readonly accounts: Pick<AccountRepository, 'findByNumber'>;
    },
  ) {}

  async send(command: SendCommand): Promise<SendResult> {
    const to = await this.deps.accounts.findByNumber(command.toAccountNumber);
    // Same error for every recipient we cannot use: do not map which numbers exist.
    if (to === undefined) throw new AccountNotFoundError('recipient');
    return this.deps.transfers.execute({
      ownerId: command.ownerId,
      idempotencyKey: command.idempotencyKey,
      fromAccountId: command.fromAccountId,
      toAccountId: to.id,
      amount: command.amount,
    });
  }
}
