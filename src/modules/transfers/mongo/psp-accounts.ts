import type { Db } from 'mongodb';
import type { Currency } from '../../../shared/money.js';
import { PSP_OWNER, pspAccountId } from '../topup-service.js';
import { collectionsOf } from './collections.js';

const CURRENCIES: readonly Currency[] = ['EUR', 'USD'];

/** Provisions the provider-side external accounts. Safe to run on every start (insert-only upsert). */
export const ensurePspAccounts = async (db: Db): Promise<void> => {
  const { accounts } = collectionsOf(db);
  for (const currency of CURRENCIES) {
    await accounts.updateOne(
      { _id: pspAccountId(currency) },
      {
        $setOnInsert: {
          ownerId: PSP_OWNER,
          kind: 'external',
          currency,
          balance: 0n,
          createdAt: new Date(0),
        },
      },
      { upsert: true },
    );
  }
};
