import type { Collection, Db } from 'mongodb';
import type { Clock } from '../../../shared/clock.js';
import type { ProfileRepository } from '../ports.js';
import { collectionsOf, type ProfileDoc } from './collections.js';

export class MongoProfileRepository implements ProfileRepository {
  private readonly profiles: Collection<ProfileDoc>;

  constructor(
    db: Db,
    private readonly clock: Clock,
  ) {
    this.profiles = collectionsOf(db).profiles;
  }

  async get(ownerId: string): Promise<string | undefined> {
    return (await this.profiles.findOne({ _id: ownerId }))?.displayName;
  }

  async set(ownerId: string, displayName: string): Promise<void> {
    await this.profiles.updateOne(
      { _id: ownerId },
      { $set: { displayName, updatedAt: this.clock.now() } },
      { upsert: true },
    );
  }
}
