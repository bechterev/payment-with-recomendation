import type { Db } from 'mongodb';

/** True when the database answers a ping within a short time; never throws, never says why not. */
export const mongoReadiness =
  (db: Db, timeoutMs = 2000): (() => Promise<boolean>) =>
  async () => {
    try {
      await db.command({ ping: 1 }, { signal: AbortSignal.timeout(timeoutMs) });
      return true;
    } catch {
      return false;
    }
  };
