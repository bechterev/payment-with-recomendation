import type { Currency, Money } from '../../shared/money.js';
import type { TransferService } from './transfer-service.js';

/** Reserved owner of the provider-side accounts. The auth guard must never issue this id to a user. */
export const PSP_OWNER = 'system:psp';
export const SYSTEM_OWNER_PREFIX = 'system:';
/** Provider-side (external) account per currency; it may go negative: it mirrors money held by the PSP. */
export const pspAccountId = (currency: Currency): string => `psp-${currency}`;

export interface TopUpEvent {
  /** The provider's event id: the deduplication key. */
  readonly id: string;
  readonly walletId: string;
  readonly amount: Money;
}

/**
 * A successful payment at the provider is an ordinary ledger transfer PSP account -> wallet.
 * Reusing TransferService gives atomicity, the ledger and exactly-once crediting for free:
 * the event id is the idempotency key, so a re-delivered event is a replay, not a second credit.
 */
export class TopUpService {
  constructor(private readonly transfers: TransferService) {}

  async credit(event: TopUpEvent): Promise<{ replayed: boolean }> {
    const { replayed } = await this.transfers.execute({
      ownerId: PSP_OWNER,
      idempotencyKey: event.id,
      fromAccountId: pspAccountId(event.amount.currency),
      toAccountId: event.walletId,
      amount: event.amount,
      toMustBeWallet: true,
    });
    return { replayed };
  }
}
