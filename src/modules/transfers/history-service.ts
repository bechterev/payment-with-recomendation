import type { Money } from '../../shared/money.js';
import type { TransferStatus } from '../ledger/index.js';
import { AccountNotFoundError } from './errors.js';
import type {
  AccountRepository,
  HistoryCursor,
  TransferHistoryRepository,
  TransferRecord,
} from './ports.js';

export interface HistoryItem {
  readonly transferId: string;
  /** From the point of view of the account whose history it is. */
  readonly direction: 'in' | 'out';
  /** Plain twelve digits; absent when the other side has no public number (provider accounts). */
  readonly counterpartyNumber?: string;
  readonly counterpartyKind: 'wallet' | 'external';
  /** What the transfer is: an ordinary payment, a refund, or a reversal. */
  readonly kind: 'payment' | 'refund' | 'reversal' | 'chargeback';
  readonly amount: Money;
  readonly status: TransferStatus;
  readonly createdAt: Date;
}

export interface HistoryPage {
  readonly items: HistoryItem[];
  /** Present only when there are older items. */
  readonly next: HistoryCursor | undefined;
}

export interface HistoryDeps {
  readonly accounts: AccountRepository;
  readonly history: TransferHistoryRepository;
}

const otherSide = (accountId: string, t: TransferRecord): string =>
  t.fromAccountId === accountId ? t.toAccountId : t.fromAccountId;

const toItem = (
  accountId: string,
  t: TransferRecord,
  other: { number?: string | undefined; kind: 'wallet' | 'external' },
): HistoryItem => {
  const outgoing = t.fromAccountId === accountId;
  return {
    transferId: t.id,
    direction: outgoing ? 'out' : 'in',
    ...(other.number === undefined ? {} : { counterpartyNumber: other.number }),
    counterpartyKind: other.kind,
    kind: t.kind ?? 'payment',
    amount: t.amount,
    status: t.status,
    createdAt: t.createdAt,
  };
};

export class HistoryService {
  constructor(private readonly deps: HistoryDeps) {}

  async list(
    ownerId: string,
    accountId: string,
    query: { readonly limit: number; readonly before?: HistoryCursor | undefined },
  ): Promise<HistoryPage> {
    const account = await this.deps.accounts.findById(accountId);
    // Same error for "missing" and "not yours": do not reveal other users' accounts.
    if (!account || account.ownerId !== ownerId) throw new AccountNotFoundError(accountId);

    // Ask for one extra row: its presence is how we know there is another page.
    const rows = await this.deps.history.listForAccount(accountId, {
      limit: query.limit + 1,
      before: query.before,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const others = new Map<string, { number?: string | undefined; kind: 'wallet' | 'external' }>();
    for (const id of new Set(page.map((t) => otherSide(accountId, t)))) {
      const other = await this.deps.accounts.findById(id);
      others.set(id, { number: other?.number, kind: other?.kind ?? 'external' });
    }
    return {
      items: page.map((t) =>
        toItem(accountId, t, others.get(otherSide(accountId, t)) ?? { kind: 'external' }),
      ),
      next:
        rows.length > query.limit && last ? { createdAt: last.createdAt, id: last.id } : undefined,
    };
  }
}
