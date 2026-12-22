import { money } from '../../../shared/money.js';
import type { AuditInput } from '../audit.js';
import type { Collections } from './collections.js';
import { toTransferRecord } from './mappers.js';

/**
 * Reads everything `auditLedger` needs from the database. It reads collection by collection, so it is
 * only a consistent picture while nothing writes (a test after the work, or a quiet moment); `openings`
 * are the balances accounts had before the ledger (tests seed accounts with money).
 */
export const readAuditInput = async (
  c: Collections,
  openings: ReadonlyMap<string, bigint> = new Map(),
): Promise<AuditInput> => {
  const [accounts, transfers, entries, keys] = await Promise.all([
    c.accounts.find().toArray(),
    c.transfers.find().toArray(),
    c.ledgerEntries.find().toArray(),
    c.idempotency.find().toArray(),
  ]);
  return {
    accounts: accounts.map((a) => ({
      id: a._id,
      kind: a.kind,
      currency: a.currency,
      balance: a.balance,
      opening: openings.get(a._id) ?? 0n,
    })),
    transfers: transfers.map(toTransferRecord),
    entries: entries.map((e) => ({
      transferId: e.transferId,
      accountId: e.accountId,
      direction: e.direction,
      amount: money(e.amount, e.currency),
    })),
    keys: keys.map((k) => ({ ownerId: k.ownerId, key: k.key, transferId: k.transferId })),
  };
};
