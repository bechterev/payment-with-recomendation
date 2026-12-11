import type { Collection, Db, Filter } from 'mongodb';
import type { HistoryCursor, TransferHistoryRepository, TransferRecord } from '../ports.js';
import { collectionsOf, type TransferDoc } from './collections.js';
import { toTransferRecord } from './mappers.js';

export class MongoTransferHistoryRepository implements TransferHistoryRepository {
  private readonly transfers: Collection<TransferDoc>;

  constructor(db: Db) {
    this.transfers = collectionsOf(db).transfers;
  }

  async listForAccount(
    accountId: string,
    query: { readonly limit: number; readonly before?: HistoryCursor | undefined },
  ): Promise<TransferRecord[]> {
    const involved: Filter<TransferDoc> = {
      $or: [{ fromAccountId: accountId }, { toAccountId: accountId }],
    };
    const { before } = query;
    // Keyset ("seek") pagination on (createdAt, _id): stable under inserts, no skipped offsets.
    const filter: Filter<TransferDoc> = before
      ? {
          $and: [
            involved,
            {
              $or: [
                { createdAt: { $lt: before.createdAt } },
                { createdAt: before.createdAt, _id: { $lt: before.id } },
              ],
            },
          ],
        }
      : involved;
    const docs = await this.transfers
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(query.limit)
      .toArray();
    return docs.map(toTransferRecord);
  }
}
