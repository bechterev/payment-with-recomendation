import { MongoServerError, type Db } from 'mongodb';
import { randomAccountNumber } from '../account-number.js';
import { collectionsOf } from './collections.js';

const DUPLICATE_KEY = 11000;
const ATTEMPTS = 5;

/**
 * Gives a public number to wallets created before numbers existed. Safe to run on every start
 * and from several instances at once: a wallet is only updated while it still has no number.
 * Returns how many wallets got one.
 */
export const backfillAccountNumbers = async (
  db: Db,
  newNumber: () => string = randomAccountNumber,
): Promise<number> => {
  const { accounts } = collectionsOf(db);
  let assigned = 0;
  const missing = accounts.find(
    { kind: 'wallet', number: { $exists: false } },
    { projection: { _id: 1 } },
  );
  for await (const { _id } of missing) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await accounts.updateOne(
          { _id, number: { $exists: false } },
          { $set: { number: newNumber() } },
        );
        assigned += result.modifiedCount;
        break;
      } catch (error) {
        const taken = error instanceof MongoServerError && error.code === DUPLICATE_KEY;
        if (!taken || attempt >= ATTEMPTS) throw error;
      }
    }
  }
  return assigned;
};
