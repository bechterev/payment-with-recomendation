import {
  MongoServerError,
  WriteConcern,
  type ClientSession,
  type Db,
  type MongoClient,
} from 'mongodb';
import { money } from '../../../shared/money.js';
import { DuplicateIdempotencyKeyError } from '../errors.js';
import type { TransferRecord, Tx, UnitOfWork } from '../ports.js';
import { collectionsOf, type Collections } from './collections.js';

const DUPLICATE_KEY = 11000;

const toTransferRecord = (d: {
  _id: string;
  ownerId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  currency: 'EUR' | 'USD';
  status: TransferRecord['status'];
  createdAt: Date;
}): TransferRecord => ({
  id: d._id,
  ownerId: d.ownerId,
  fromAccountId: d.fromAccountId,
  toAccountId: d.toAccountId,
  amount: money(d.amount, d.currency),
  status: d.status,
  createdAt: d.createdAt,
});

const txFor = (c: Collections, session: ClientSession): Tx => ({
  accounts: {
    get: async (id) => {
      const d = await c.accounts.findOne({ _id: id }, { session });
      return d ? { id: d._id, ownerId: d.ownerId, kind: d.kind, currency: d.currency } : undefined;
    },
    debit: async (account, amount) => {
      // A wallet is debited only if the balance covers the amount: check and write are one atomic
      // operation, so two concurrent debits cannot both pass (no write skew). The external
      // account is allowed to go negative.
      const filter =
        account.kind === 'external'
          ? { _id: account.id }
          : { _id: account.id, balance: { $gte: amount.amount } };
      const result = await c.accounts.updateOne(
        filter,
        { $inc: { balance: -amount.amount } },
        { session },
      );
      return result.matchedCount === 1;
    },
    credit: async (account, amount) => {
      await c.accounts.updateOne(
        { _id: account.id },
        { $inc: { balance: amount.amount } },
        { session },
      );
    },
  },
  ledger: {
    append: async (entries) => {
      await c.ledgerEntries.insertMany(
        entries.map((e) => ({
          transferId: e.transferId,
          accountId: e.accountId,
          direction: e.direction,
          amount: e.amount.amount,
          currency: e.amount.currency,
        })),
        { session },
      );
    },
  },
  transfers: {
    insert: async (t) => {
      await c.transfers.insertOne(
        {
          _id: t.id,
          ownerId: t.ownerId,
          fromAccountId: t.fromAccountId,
          toAccountId: t.toAccountId,
          amount: t.amount.amount,
          currency: t.amount.currency,
          status: t.status,
          createdAt: t.createdAt,
        },
        { session },
      );
    },
    get: async (id) => {
      const d = await c.transfers.findOne({ _id: id }, { session });
      return d ? toTransferRecord(d) : undefined;
    },
  },
  idempotency: {
    find: async (ownerId, key) => {
      const d = await c.idempotency.findOne({ ownerId, key }, { session });
      return d
        ? { ownerId: d.ownerId, key: d.key, requestHash: d.requestHash, transferId: d.transferId }
        : undefined;
    },
    insert: async (record) => {
      try {
        await c.idempotency.insertOne({ ...record }, { session });
      } catch (error) {
        if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
          throw new DuplicateIdempotencyKeyError();
        }
        throw error;
      }
    },
  },
});

/**
 * Runs the callback in a MongoDB multi-document transaction (requires a replica set).
 * withTransaction retries the callback on transient errors such as write conflicts.
 */
export class MongoUnitOfWork implements UnitOfWork {
  constructor(
    private readonly client: MongoClient,
    private readonly db: Db,
  ) {}

  async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const session = this.client.startSession();
    try {
      return await session.withTransaction(() => fn(txFor(collectionsOf(this.db), session)), {
        readConcern: { level: 'snapshot' },
        writeConcern: new WriteConcern('majority'),
      });
    } finally {
      await session.endSession();
    }
  }
}
