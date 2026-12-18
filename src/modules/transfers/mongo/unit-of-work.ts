import {
  MongoServerError,
  WriteConcern,
  type ClientSession,
  type Db,
  type MongoClient,
} from 'mongodb';
import { transition } from '../../ledger/index.js';
import {
  DuplicateIdempotencyKeyError,
  KycRequestPendingError,
  ReversalAlreadyRequestedError,
} from '../errors.js';
import type { Tx, UnitOfWork } from '../ports.js';
import { PSP_OWNER } from '../topup-service.js';
import { collectionsOf, type Collections } from './collections.js';
import { toKycRequest, toReversalRequest, toTransferRecord } from './mappers.js';

const DUPLICATE_KEY = 11000;
const DAY_MS = 86_400_000;

const txFor = (c: Collections, session: ClientSession): Tx => ({
  accounts: {
    get: async (id) => {
      const d = await c.accounts.findOne({ _id: id }, { session });
      return d ? { id: d._id, ownerId: d.ownerId, kind: d.kind, currency: d.currency } : undefined;
    },
    debit: async (account, amount, options) => {
      // A wallet is debited only if the balance covers the amount: check and write are one atomic
      // operation, so two concurrent debits cannot both pass (no write skew). The external
      // account is allowed to go negative.
      const filter =
        account.kind === 'external' || options?.allowOverdraft === true
          ? { _id: account.id }
          : { _id: account.id, balance: { $gte: amount.amount + (options?.reserve ?? 0n) } };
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
          ...(t.kind === undefined ? {} : { kind: t.kind }),
          ...(t.relatedTransferId === undefined ? {} : { relatedTransferId: t.relatedTransferId }),
          ...(t.reason === undefined ? {} : { reason: t.reason }),
        },
        { session },
      );
    },
    get: async (id) => {
      const d = await c.transfers.findOne({ _id: id }, { session });
      return d ? toTransferRecord(d) : undefined;
    },
    addRefunded: async (id, amount) => {
      // Check and write are one atomic update: two concurrent refunds cannot both fit into what is left.
      const result = await c.transfers.updateOne(
        {
          _id: id,
          status: 'completed',
          $expr: { $lte: [{ $add: [{ $ifNull: ['$refundedMinor', 0n] }, amount] }, '$amount'] },
        },
        { $inc: { refundedMinor: amount } },
        { session },
      );
      return result.matchedCount === 1;
    },
    recentTopUps: async (walletId, since) => {
      const docs = await c.transfers
        .find(
          {
            toAccountId: walletId,
            ownerId: PSP_OWNER,
            createdAt: { $gt: since },
            $or: [{ kind: { $exists: false } }, { kind: 'payment' }],
          },
          { session },
        )
        .toArray();
      return docs.map(toTransferRecord);
    },
    markReversed: async (id) => {
      const result = await c.transfers.updateOne(
        {
          _id: id,
          status: 'completed',
          $or: [{ refundedMinor: { $exists: false } }, { refundedMinor: 0n }],
        },
        { $set: { status: transition('completed', 'reverse') } },
        { session },
      );
      return result.matchedCount === 1;
    },
  },
  reversalRequests: {
    insert: async (r) => {
      try {
        await c.reversalRequests.insertOne(
          {
            _id: r.id,
            transferId: r.transferId,
            reason: r.reason,
            requestedBy: r.requestedBy,
            status: r.status,
            createdAt: r.createdAt,
          },
          { session },
        );
      } catch (error) {
        // The partial unique index allows one pending request per payment.
        if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
          throw new ReversalAlreadyRequestedError();
        }
        throw error;
      }
    },
    get: async (id) => {
      const d = await c.reversalRequests.findOne({ _id: id }, { session });
      return d ? toReversalRequest(d) : undefined;
    },
    findPendingForTransfer: async (transferId) => {
      const d = await c.reversalRequests.findOne({ transferId, status: 'pending' }, { session });
      return d ? toReversalRequest(d) : undefined;
    },
    list: async (status, limit) => {
      const docs = await c.reversalRequests
        .find(status === undefined ? {} : { status }, { session })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .toArray();
      return docs.map(toReversalRequest);
    },
    decide: async (id, decision) => {
      // One conditional update: of two operators deciding at once only one sees it still pending.
      const result = await c.reversalRequests.updateOne(
        { _id: id, status: 'pending' },
        {
          $set: {
            status: decision.status,
            decidedBy: decision.decidedBy,
            decidedAt: decision.decidedAt,
            ...(decision.reversalTransferId === undefined
              ? {}
              : { reversalTransferId: decision.reversalTransferId }),
            ...(decision.note === undefined ? {} : { note: decision.note }),
          },
        },
        { session },
      );
      return result.matchedCount === 1;
    },
  },
  kycRequests: {
    insert: async (r) => {
      try {
        await c.kycRequests.insertOne(
          {
            _id: r.id,
            userId: r.userId,
            level: r.level,
            requestedBy: r.requestedBy,
            status: r.status,
            createdAt: r.createdAt,
          },
          { session },
        );
      } catch (error) {
        // The partial unique index allows one pending request per user.
        if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
          throw new KycRequestPendingError();
        }
        throw error;
      }
    },
    get: async (id) => {
      const d = await c.kycRequests.findOne({ _id: id }, { session });
      return d ? toKycRequest(d) : undefined;
    },
    pendingForUser: async (userId) => {
      const d = await c.kycRequests.findOne({ userId, status: 'pending' }, { session });
      return d ? toKycRequest(d) : undefined;
    },
    list: async (status, limit) => {
      const docs = await c.kycRequests
        .find(status === undefined ? {} : { status }, { session })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .toArray();
      return docs.map(toKycRequest);
    },
    decide: async (id, decision) => {
      const result = await c.kycRequests.updateOne(
        { _id: id, status: 'pending' },
        {
          $set: {
            status: decision.status,
            decidedBy: decision.decidedBy,
            decidedAt: decision.decidedAt,
            ...(decision.note === undefined ? {} : { note: decision.note }),
          },
        },
        { session },
      );
      return result.matchedCount === 1;
    },
  },
  kyc: {
    level: async (userId) => (await c.kyc.findOne({ _id: userId }, { session }))?.level ?? 'none',
    get: async (userId) => {
      const d = await c.kyc.findOne({ _id: userId }, { session });
      return d === null
        ? undefined
        : { userId: d._id, level: d.level, setBy: d.setBy, setAt: d.setAt };
    },
    set: async (record) => {
      await c.kyc.replaceOne(
        { _id: record.userId },
        { level: record.level, setBy: record.setBy, setAt: record.setAt },
        { upsert: true, session },
      );
    },
    spend: async (userId, currency, day, amount, limit) => {
      // Read and write in one snapshot transaction: two payments at once both read the same total,
      // and the second to write meets a write conflict, is retried, and then sees the first one's.
      const id = JSON.stringify([userId, currency, day]);
      const used = (await c.kycUsage.findOne({ _id: id }, { session }))?.sent ?? 0n;
      if (used + amount > limit) return false;
      await c.kycUsage.updateOne(
        { _id: id },
        {
          $inc: { sent: amount },
          $setOnInsert: { expiresAt: new Date((day + 3) * DAY_MS) },
        },
        { upsert: true, session },
      );
      return true;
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
