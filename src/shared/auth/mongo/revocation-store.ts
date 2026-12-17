import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { RevocationStore } from '../revocation.js';

const DUPLICATE_KEY = 11000;

interface RevocationDoc {
  readonly _id: string;
  revokedUntil: number;
}

/**
 * One document per user that ever revoked. `$max` makes a later revocation win and an older one
 * harmless, also when two instances write at once; the rare duplicate-key race on the first upsert
 * is retried once.
 */
export class MongoRevocationStore implements RevocationStore {
  private readonly docs: Collection<RevocationDoc>;

  constructor(db: Db) {
    this.docs = db.collection<RevocationDoc>('token_revocations');
  }

  async revokedUntil(userId: string): Promise<number | undefined> {
    return (await this.docs.findOne({ _id: userId }))?.revokedUntil;
  }

  async revoke(userId: string, atSeconds: number): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.docs.updateOne(
          { _id: userId },
          { $max: { revokedUntil: atSeconds } },
          { upsert: true },
        );
        return;
      } catch (error) {
        if (attempt >= 2 || !(error instanceof MongoServerError) || error.code !== DUPLICATE_KEY) {
          throw error;
        }
      }
    }
  }
}
