import type { LedgerEntry } from '../../ledger/index.js';
import { DuplicateIdempotencyKeyError, DuplicateWalletError } from '../errors.js';
import type {
  AccountRecord,
  AccountRepository,
  AccountView,
  IdempotencyRecord,
  TransferRecord,
  Tx,
  UnitOfWork,
} from '../ports.js';

interface AccountRow extends AccountRecord {
  balance: bigint;
  createdAt: Date;
}
interface State {
  accounts: Map<string, AccountRow>;
  ledger: LedgerEntry[];
  transfers: Map<string, TransferRecord>;
  idempotency: Map<string, IdempotencyRecord>;
}

const emptyState = (): State => ({
  accounts: new Map(),
  ledger: [],
  transfers: new Map(),
  idempotency: new Map(),
});
const idemId = (ownerId: string, key: string): string => `${ownerId}\u0000${key}`;
const toView = (row: AccountRow): AccountView => ({
  id: row.id,
  ownerId: row.ownerId,
  kind: row.kind,
  currency: row.currency,
  balance: row.balance,
  createdAt: row.createdAt,
});
const toRecord = (row: AccountRow | undefined): AccountRecord | undefined =>
  row && { id: row.id, ownerId: row.ownerId, kind: row.kind, currency: row.currency };

/** Test double: serialised transactions with commit-on-success / rollback-on-throw semantics. */
export class InMemoryStore {
  /** Test hook: runs right before ledger entries are appended (use it to inject failures). */
  beforeLedgerAppend: (() => void) | undefined;
  private state: State = emptyState();
  private queue: Promise<unknown> = Promise.resolve();

  readonly uow: UnitOfWork = {
    run: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => this.serial(() => this.runIn(fn)),
  };

  /** Committed-state account repository (used outside money transactions). */
  readonly accounts: AccountRepository = {
    insert: (account) => {
      const clash =
        account.kind === 'wallet' &&
        [...this.state.accounts.values()].some(
          (r) =>
            r.kind === 'wallet' && r.ownerId === account.ownerId && r.currency === account.currency,
        );
      if (clash) return Promise.reject(new DuplicateWalletError());
      this.state.accounts.set(account.id, { ...account, balance: 0n });
      return Promise.resolve();
    },
    findById: (id) => {
      const row = this.state.accounts.get(id);
      return Promise.resolve(row && toView(row));
    },
    findWallet: (ownerId, currency) => {
      const row = [...this.state.accounts.values()].find(
        (r) => r.kind === 'wallet' && r.ownerId === ownerId && r.currency === currency,
      );
      return Promise.resolve(row && toView(row));
    },
    listByOwner: (ownerId) =>
      Promise.resolve(
        [...this.state.accounts.values()].filter((r) => r.ownerId === ownerId).map(toView),
      ),
  };

  seed(account: AccountRecord, balance: bigint): void {
    this.state.accounts.set(account.id, { ...account, balance, createdAt: new Date(0) });
  }
  balance(accountId: string): bigint {
    return this.state.accounts.get(accountId)?.balance ?? 0n;
  }
  entries(): readonly LedgerEntry[] {
    return this.state.ledger;
  }
  transferCount(): number {
    return this.state.transfers.size;
  }
  idempotencyCount(): number {
    return this.state.idempotency.size;
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async runIn<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const draft = structuredClone(this.state);
    const result = await fn(this.txFor(draft));
    this.state = draft;
    return result;
  }

  private txFor(s: State): Tx {
    const row = (id: string): AccountRow => {
      const found = s.accounts.get(id);
      if (!found) throw new Error(`unknown account ${id}`);
      return found;
    };
    return {
      accounts: {
        get: (id) => Promise.resolve(toRecord(s.accounts.get(id))),
        debit: (account, amount) => {
          const r = row(account.id);
          if (account.kind === 'wallet' && r.balance < amount.amount) return Promise.resolve(false);
          r.balance -= amount.amount;
          return Promise.resolve(true);
        },
        credit: (account, amount) => {
          row(account.id).balance += amount.amount;
          return Promise.resolve();
        },
      },
      ledger: {
        append: (entries) => {
          this.beforeLedgerAppend?.();
          s.ledger.push(...entries);
          return Promise.resolve();
        },
      },
      transfers: {
        insert: (t) => {
          s.transfers.set(t.id, t);
          return Promise.resolve();
        },
        get: (id) => Promise.resolve(s.transfers.get(id)),
      },
      idempotency: {
        find: (ownerId, key) => Promise.resolve(s.idempotency.get(idemId(ownerId, key))),
        insert: (record) => {
          const id = idemId(record.ownerId, record.key);
          if (s.idempotency.has(id)) return Promise.reject(new DuplicateIdempotencyKeyError());
          s.idempotency.set(id, record);
          return Promise.resolve();
        },
      },
    };
  }
}
