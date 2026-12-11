import { MongoClient } from 'mongodb';

/** useBigInt64 keeps int64 money fields as bigint (never a lossy double). */
export const createMongoClient = (uri: string): MongoClient =>
  new MongoClient(uri, { useBigInt64: true, ignoreUndefined: true });
