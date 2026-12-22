import type { Clock } from '../../shared/clock.js';
import type { Money } from '../../shared/money.js';
import {
  CurrencyMismatchError,
  maskName,
  parseAccountNumber,
  type AccountRepository,
  type ProfileRepository,
  type AccountService,
  type TransferResult,
  type TransferService,
} from '../transfers/index.js';
import { DraftExpiredError, DraftNotFoundError, InvalidDraftError } from './errors.js';

/**
 * A prepared transfer awaiting the user's decision. The assistant can only CREATE drafts;
 * moving money happens in `DraftService.confirm`, called by the user's own request, never by the model.
 */
export interface Draft {
  readonly id: string;
  readonly userId: string;
  readonly fromAccountId: string;
  /** Internal id of the recipient account. Never shown to the user or the model. */
  readonly toAccountId: string;
  /** What the user sees and confirms: the recipient's public number (plain digits). */
  readonly toAccountNumber: string;
  /** The recipient's name in masked form ("Bob K."), when they have set one: lets the user check who is paid. */
  readonly toHolder?: string;
  readonly amount: Money;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly status: 'pending' | 'confirmed';
  readonly transferId?: string;
}

export interface DraftStore {
  insert(draft: Draft): Promise<void>;
  get(id: string): Promise<Draft | undefined>;
  /** Idempotent. */
  markConfirmed(id: string, transferId: string): Promise<void>;
}

export interface DraftInput {
  readonly fromAccountId: string;
  /** As typed by the user: spaces and dashes are fine. */
  readonly toAccountNumber: string;
  readonly amount: Money;
}

export interface DraftDeps {
  readonly store: DraftStore;
  readonly accounts: AccountService;
  /** Looks up the recipient (usually someone else's account) so a draft that cannot succeed is never offered. */
  readonly recipients: Pick<AccountRepository, 'findByNumber'>;
  /** Display names, to show the recipient in masked form. */
  readonly profiles: Pick<ProfileRepository, 'get'>;
  readonly transfers: TransferService;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly ttlMs: number;
}

export class DraftService {
  constructor(private readonly deps: DraftDeps) {}

  async create(
    userId: string,
    input: DraftInput,
  ): Promise<{ draft: Draft; insufficientFunds: boolean }> {
    // Throws AccountNotFoundError for a missing or foreign source account.
    const from = await this.deps.accounts.get(userId, input.fromAccountId);
    if (from.currency !== input.amount.currency) {
      throw new CurrencyMismatchError(`amount must be in ${from.currency}`);
    }
    // A mistyped number is caught by its check digits before anything is looked up.
    const toNumber = parseAccountNumber(input.toAccountNumber);
    if (toNumber === undefined) throw new InvalidDraftError('that is not a valid account number');
    // One message for "unknown" and "wrong currency": no way to probe other people's accounts.
    const to = await this.deps.recipients.findByNumber(toNumber);
    if (to === undefined || to.currency !== input.amount.currency) {
      throw new InvalidDraftError('the recipient account cannot receive this amount');
    }
    if (to.id === from.id)
      throw new InvalidDraftError('source and destination are the same account');
    const name = await this.deps.profiles.get(to.ownerId);
    const createdAt = this.deps.clock.now();
    const draft: Draft = {
      id: this.deps.newId(),
      userId,
      fromAccountId: input.fromAccountId,
      toAccountId: to.id,
      toAccountNumber: toNumber,
      ...(name === undefined ? {} : { toHolder: maskName(name) }),
      amount: input.amount,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + this.deps.ttlMs),
      status: 'pending',
    };
    await this.deps.store.insert(draft);
    return { draft, insufficientFunds: from.balance < input.amount.amount };
  }

  async confirm(
    userId: string,
    draftId: string,
  ): Promise<TransferResult & { readonly toAccountNumber: string }> {
    const draft = await this.deps.store.get(draftId);
    // Same error for "missing" and "not yours".
    if (!draft || draft.userId !== userId) throw new DraftNotFoundError();
    // The draft id is the idempotency key: a double click or a retry replays instead of paying twice.
    const idempotencyKey = `draft:${draft.id}`;
    // Expiry refuses a NEW payment only. A draft can be `pending` although its money has moved (the
    // process died before marking it): telling the user "expired" then would invite a second payment.
    if (
      draft.status === 'pending' &&
      this.deps.clock.now().getTime() > draft.expiresAt.getTime() &&
      !(await this.deps.transfers.wasExecuted(userId, idempotencyKey))
    ) {
      throw new DraftExpiredError();
    }
    const result = await this.deps.transfers.execute({
      ownerId: userId,
      idempotencyKey,
      fromAccountId: draft.fromAccountId,
      toAccountId: draft.toAccountId,
      amount: draft.amount,
    });
    await this.deps.store.markConfirmed(draft.id, result.transfer.id);
    return { ...result, toAccountNumber: draft.toAccountNumber };
  }
}
