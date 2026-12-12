import type { Db } from 'mongodb';
import { assistantCollectionsOf } from './collections.js';

export const ensureAssistantIndexes = async (db: Db): Promise<void> => {
  const c = assistantCollectionsOf(db);
  await c.drafts.createIndex({ userId: 1, createdAt: -1 }, undefined, undefined);
  // TTL indexes: Mongo removes a document once the date in the field has passed.
  await c.drafts.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 }, undefined);
  await c.counters.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }, undefined);
};
