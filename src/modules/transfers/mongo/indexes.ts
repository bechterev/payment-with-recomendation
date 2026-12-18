import type { Db } from 'mongodb';
import { collectionsOf } from './collections.js';

/** Creates the indexes the service relies on. The unique idempotency index is mandatory. */
export const ensureIndexes = async (db: Db): Promise<void> => {
  const c = collectionsOf(db);
  // One wallet per owner and currency. Partial: it constrains wallets only (external accounts are exempt).
  await c.accounts.createIndex(
    { ownerId: 1, currency: 1 },
    { unique: true, partialFilterExpression: { kind: 'wallet' } },
    undefined,
  );
  // Public account numbers are unique. Partial: provider accounts have none.
  await c.accounts.createIndex(
    { number: 1 },
    { unique: true, partialFilterExpression: { number: { $type: 'string' } } },
    undefined,
  );
  await c.accounts.createIndex({ ownerId: 1, createdAt: 1 });
  await c.idempotency.createIndex({ ownerId: 1, key: 1 }, { unique: true }, undefined);
  await c.ledgerEntries.createIndex({ transferId: 1 });
  await c.ledgerEntries.createIndex({ accountId: 1 });
  await c.transfers.createIndex({ ownerId: 1, createdAt: -1 });
  // One pending reversal request per payment, also when two operators ask at the same moment.
  await c.reversalRequests.createIndex(
    { transferId: 1 },
    { unique: true, partialFilterExpression: { status: 'pending' } },
    undefined,
  );
  await c.reversalRequests.createIndex({ transferId: 1, status: 1 });
  await c.reversalRequests.createIndex({ status: 1, createdAt: -1 });
  // One pending request per user, also when two operators ask at the same moment.
  await c.kycRequests.createIndex(
    { userId: 1 },
    { unique: true, partialFilterExpression: { status: 'pending' } },
    undefined,
  );
  await c.kycRequests.createIndex({ status: 1, createdAt: -1 });
  await c.kycUsage.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }, undefined);
  // Risk assessments are read per user, per payment and per bucket, newest first (ADR 0027).
  await c.riskAssessments.createIndex({ userId: 1, computedAt: -1 });
  await c.riskAssessments.createIndex({ transferId: 1 });
  await c.riskAssessments.createIndex({ bucket: 1, computedAt: -1 });
  // The review queue is worked oldest first, per status (ADR 0028).
  await c.riskCases.createIndex({ status: 1, openedAt: 1 });
  // History is read per account on either side of a transfer, newest first.
  await c.transfers.createIndex({ fromAccountId: 1, createdAt: -1, _id: -1 });
  await c.transfers.createIndex({ toAccountId: 1, createdAt: -1, _id: -1 });
};
