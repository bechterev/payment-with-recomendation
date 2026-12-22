import { transition, type LedgerEntry } from '../../ledger/index.js';
import type { AuditInput } from '../audit.js';
import { PSP_OWNER } from '../topup-service.js';
import {
  DuplicateAccountNumberError,
  DuplicateIdempotencyKeyError,
  DuplicateWalletError,
  KycRequestPendingError,
} from '../errors.js';
import type {
  AccountRecord,
  AccountRepository,
  AccountView,
  IdempotencyRecord,
  KycRecord,
  KycRequest,
  ProfileRepository,
  ReversalRequest,
  TransferHistoryRepository,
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
  reversalRequests: Map<string, ReversalRequest>;
  kyc: Map<string, KycRecord>;
  kycRequests: Map<string, KycRequest>;
  kycUsage: Map<string, bigint>;
}

const emptyState = (): State => ({
  accounts: new Map(),
  ledger: [],
  transfers: new Map(),
  idempotency: new Map(),
  reversalRequests: new Map(),
  kyc: new Map(),
  kycRequests: new Map(),
  kycUsage: new Map(),
});
const idemId = (ownerId: string, key: string): string => `${ownerId}\u0000${key}`;
const toView = (row: AccountRow): AccountView => ({
  id: row.id,
  ownerId: row.ownerId,
  kind: row.kind,
  currency: row.currency,
  ...(row.number === undefined ? {} : { number: row.number }),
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
      const numberTaken =
        account.number !== undefined &&
        [...this.state.accounts.values()].some((r) => r.number === account.number);
      if (numberTaken) return Promise.reject(new DuplicateAccountNumberError());
      this.state.accounts.set(account.id, { ...account, balance: 0n });
      return Promise.resolve();
    },
    findById: (id) => {
      const row = this.state.accounts.get(id);
      return Promise.resolve(row && toView(row));
    },
    findByNumber: (number) => {
      const row = [...this.state.accounts.values()].find((r) => r.number === number);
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

  /** Committed-state history repository: newest first, ties broken by id (both descending). */
  readonly history: TransferHistoryRepository = {
    listForAccount: (accountId, { limit, before }) => {
      const older = (t: TransferRecord): boolean =>
        !before ||
        t.createdAt.getTime() < before.createdAt.getTime() ||
        (t.createdAt.getTime() === before.createdAt.getTime() && t.id < before.id);
      const rows = [...this.state.transfers.values()]
        .filter((t) => (t.fromAccountId === accountId || t.toAccountId === accountId) && older(t))
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        );
      return Promise.resolve(rows.slice(0, limit));
    },
  };

  private readonly names = new Map<string, string>();
  readonly profiles: ProfileRepository = {
    get: (ownerId) => Promise.resolve(this.names.get(ownerId)),
    set: (ownerId, displayName) => {
      this.names.set(ownerId, displayName);
      return Promise.resolve();
    },
  };

  seedTransfer(transfer: TransferRecord): void {
    this.state.transfers.set(transfer.id, transfer);
  }
  seed(account: AccountRecord, balance: bigint, createdAt = new Date(0)): void {
    this.state.accounts.set(account.id, { ...account, balance, createdAt });
  }
  balance(accountId: string): bigint {
    return this.state.accounts.get(accountId)?.balance ?? 0n;
  }
  entries(): readonly LedgerEntry[] {
    return this.state.ledger;
  }
  transferRecord(id: string): TransferRecord | undefined {
    return this.state.transfers.get(id);
  }
  transferCount(): number {
    return this.state.transfers.size;
  }
  idempotencyCount(): number {
    return this.state.idempotency.size;
  }
  /** Everything the ledger audit reads, as committed now. Openings are what the test seeded. */
  auditInput(openings: ReadonlyMap<string, bigint> = new Map()): AuditInput {
    return {
      accounts: [...this.state.accounts.values()].map((r) => ({
        id: r.id,
        kind: r.kind,
        currency: r.currency,
        balance: r.balance,
        opening: openings.get(r.id) ?? 0n,
      })),
      transfers: [...this.state.transfers.values()],
      entries: this.state.ledger,
      keys: [...this.state.idempotency.values()].map((k) => ({
        ownerId: k.ownerId,
        key: k.key,
        transferId: k.transferId,
      })),
    };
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
        debit: (account, amount, options) => {
          const r = row(account.id);
          const covered =
            r.balance >= amount.amount + (options?.reserve ?? 0n) ||
            options?.allowOverdraft === true;
          if (account.kind === 'wallet' && !covered) return Promise.resolve(false);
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
        addRefunded: (id, amount) => {
          const t = s.transfers.get(id);
          if (t?.status !== 'completed') return Promise.resolve(false);
          const total = (t.refundedMinor ?? 0n) + amount;
          if (total > t.amount.amount) return Promise.resolve(false);
          s.transfers.set(id, { ...t, refundedMinor: total });
          return Promise.resolve(true);
        },
        recentTopUps: (walletId, since) =>
          Promise.resolve(
            [...s.transfers.values()].filter(
              (t) =>
                t.toAccountId === walletId &&
                t.ownerId === PSP_OWNER &&
                (t.kind === undefined || t.kind === 'payment') &&
                t.createdAt.getTime() > since.getTime(),
            ),
          ),
        markReversed: (id) => {
          const t = s.transfers.get(id);
          if (t?.status !== 'completed' || (t.refundedMinor ?? 0n) > 0n)
            return Promise.resolve(false);
          s.transfers.set(id, { ...t, status: transition(t.status, 'reverse') });
          return Promise.resolve(true);
        },
      },
      reversalRequests: {
        insert: (request) => {
          s.reversalRequests.set(request.id, request);
          return Promise.resolve();
        },
        get: (id) => Promise.resolve(s.reversalRequests.get(id)),
        findPendingForTransfer: (transferId) =>
          Promise.resolve(
            [...s.reversalRequests.values()].find(
              (r) => r.transferId === transferId && r.status === 'pending',
            ),
          ),
        list: (status, limit) =>
          Promise.resolve(
            [...s.reversalRequests.values()]
              .filter((r) => status === undefined || r.status === status)
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, limit),
          ),
        decide: (id, decision) => {
          const r = s.reversalRequests.get(id);
          if (r?.status !== 'pending') return Promise.resolve(false);
          s.reversalRequests.set(id, { ...r, ...decision });
          return Promise.resolve(true);
        },
      },
      kycRequests: {
        insert: (request) => {
          const pending = [...s.kycRequests.values()].some(
            (r) => r.userId === request.userId && r.status === 'pending',
          );
          if (pending) return Promise.reject(new KycRequestPendingError());
          s.kycRequests.set(request.id, request);
          return Promise.resolve();
        },
        get: (id) => Promise.resolve(s.kycRequests.get(id)),
        pendingForUser: (userId) =>
          Promise.resolve(
            [...s.kycRequests.values()].find((r) => r.userId === userId && r.status === 'pending'),
          ),
        list: (status, limit) =>
          Promise.resolve(
            [...s.kycRequests.values()]
              .filter((r) => status === undefined || r.status === status)
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, limit),
          ),
        decide: (id, decision) => {
          const r = s.kycRequests.get(id);
          if (r?.status !== 'pending') return Promise.resolve(false);
          s.kycRequests.set(id, { ...r, ...decision });
          return Promise.resolve(true);
        },
      },
      kyc: {
        level: (userId) => Promise.resolve(s.kyc.get(userId)?.level ?? 'none'),
        get: (userId) => Promise.resolve(s.kyc.get(userId)),
        set: (record) => {
          s.kyc.set(record.userId, record);
          return Promise.resolve();
        },
        spend: (userId, currency, day, amount, limit) => {
          const key = JSON.stringify([userId, currency, day]);
          const total = (s.kycUsage.get(key) ?? 0n) + amount;
          if (total > limit) return Promise.resolve(false);
          s.kycUsage.set(key, total);
          return Promise.resolve(true);
        },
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
