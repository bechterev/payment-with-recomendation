import type { Collection, Db } from 'mongodb';
import { money } from '../../../shared/money.js';
import type { Draft, DraftStore } from '../drafts.js';
import { assistantCollectionsOf, type DraftDoc } from './collections.js';

const KEEP_AFTER_EXPIRY_MS = 30 * 86_400_000;

const toDraft = (d: DraftDoc): Draft => ({
  id: d._id,
  userId: d.userId,
  fromAccountId: d.fromAccountId,
  toAccountId: d.toAccountId,
  toAccountNumber: d.toAccountNumber ?? '',
  ...(d.toHolder === undefined ? {} : { toHolder: d.toHolder }),
  amount: money(d.amount, d.currency),
  createdAt: d.createdAt,
  expiresAt: d.expiresAt,
  status: d.status,
  ...(d.transferId === undefined ? {} : { transferId: d.transferId }),
});

export class MongoDraftStore implements DraftStore {
  private readonly drafts: Collection<DraftDoc>;

  constructor(db: Db) {
    this.drafts = assistantCollectionsOf(db).drafts;
  }

  async insert(draft: Draft): Promise<void> {
    await this.drafts.insertOne({
      _id: draft.id,
      userId: draft.userId,
      fromAccountId: draft.fromAccountId,
      toAccountId: draft.toAccountId,
      toAccountNumber: draft.toAccountNumber,
      ...(draft.toHolder === undefined ? {} : { toHolder: draft.toHolder }),
      amount: draft.amount.amount,
      currency: draft.amount.currency,
      status: draft.status,
      createdAt: draft.createdAt,
      expiresAt: draft.expiresAt,
      purgeAt: new Date(draft.expiresAt.getTime() + KEEP_AFTER_EXPIRY_MS),
    });
  }

  async get(id: string): Promise<Draft | undefined> {
    const doc = await this.drafts.findOne({ _id: id });
    return doc ? toDraft(doc) : undefined;
  }

  async markConfirmed(id: string, transferId: string): Promise<void> {
    await this.drafts.updateOne({ _id: id }, { $set: { status: 'confirmed', transferId } });
  }
}
