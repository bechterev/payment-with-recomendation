import { beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../shared/money.js';
import { AccountNotFoundError } from './errors.js';
import { HistoryService } from './history-service.js';
import type { HistoryCursor, TransferRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';

let store: InMemoryStore;
let service: HistoryService;

const transfer = (
  id: string,
  from: string,
  to: string,
  atMs: number,
  cents = 10n,
): TransferRecord => ({
  id,
  ownerId: 'whoever',
  fromAccountId: from,
  toAccountId: to,
  amount: money(cents, 'EUR'),
  status: 'completed',
  createdAt: new Date(atMs),
});
const ids = (page: { items: { transferId: string }[] }): string[] =>
  page.items.map((i) => i.transferId);

beforeEach(() => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    0n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  store.seed({ id: 'wc', ownerId: 'carol', kind: 'wallet', currency: 'EUR' }, 0n);
  service = new HistoryService({ accounts: store.accounts, history: store.history });
});

describe('HistoryService.list', () => {
  it('is empty for an account without transfers', async () => {
    expect(await service.list('alice', 'wa', { limit: 10 })).toEqual({
      items: [],
      next: undefined,
    });
  });
  it('shows direction and counterparty from the account’s point of view, newest first', async () => {
    store.seedTransfer(transfer('t1', 'wa', 'wb', 1000, 30n));
    store.seedTransfer(transfer('t2', 'wb', 'wa', 2000, 50n));

    const alice = await service.list('alice', 'wa', { limit: 10 });
    const bob = await service.list('bob', 'wb', { limit: 10 });

    expect(alice.items).toMatchObject([
      {
        transferId: 't2',
        direction: 'in',
        counterpartyNumber: '999999999951',
        counterpartyKind: 'wallet',
        amount: money(50n, 'EUR'),
      },
      {
        transferId: 't1',
        direction: 'out',
        counterpartyNumber: '999999999951',
        amount: money(30n, 'EUR'),
      },
    ]);
    expect(bob.items.map((i) => i.direction)).toEqual(['out', 'in']);
  });
  it('does not include transfers between other accounts', async () => {
    store.seedTransfer(transfer('t1', 'wb', 'wc', 1000));
    store.seedTransfer(transfer('t2', 'wa', 'wb', 2000));

    expect(ids(await service.list('alice', 'wa', { limit: 10 }))).toEqual(['t2']);
  });
  it('answers not found for someone else’s account and for an unknown one alike', async () => {
    await expect(service.list('alice', 'wb', { limit: 10 })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    await expect(service.list('alice', 'nope', { limit: 10 })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });

  describe('pagination', () => {
    beforeEach(() => {
      // t3, t4, t5 share one millisecond: only the id tiebreaker keeps the order stable.
      store.seedTransfer(transfer('t1', 'wa', 'wb', 1000));
      store.seedTransfer(transfer('t2', 'wb', 'wa', 2000));
      store.seedTransfer(transfer('t3', 'wa', 'wb', 3000));
      store.seedTransfer(transfer('t4', 'wa', 'wb', 3000));
      store.seedTransfer(transfer('t5', 'wb', 'wa', 3000));
    });

    it('walks every transfer exactly once, in order, across pages that split a timestamp tie', async () => {
      const seen: string[] = [];
      let before: HistoryCursor | undefined;
      let pages = 0;
      do {
        const page = await service.list('alice', 'wa', { limit: 2, before });
        seen.push(...ids(page));
        before = page.next;
        pages += 1;
      } while (before && pages < 10);

      expect(seen).toEqual(['t5', 't4', 't3', 't2', 't1']);
      expect(pages).toBe(3);
    });
    it('has no next page when the last page is exactly full', async () => {
      const page = await service.list('alice', 'wa', { limit: 5 });

      expect(page.items).toHaveLength(5);
      expect(page.next).toBeUndefined();
    });
    it('has a next page when exactly one item is left over', async () => {
      const page = await service.list('alice', 'wa', { limit: 4 });

      expect(page.items).toHaveLength(4);
      expect(page.next).toEqual({ createdAt: new Date(2000), id: 't2' });
    });
    it('does not move when new transfers arrive while paging (cursor, not offset)', async () => {
      const first = await service.list('alice', 'wa', { limit: 2 });
      store.seedTransfer(transfer('t6', 'wa', 'wb', 9000));
      const second = await service.list('alice', 'wa', { limit: 2, before: first.next });

      expect(ids(first)).toEqual(['t5', 't4']);
      expect(ids(second)).toEqual(['t3', 't2']);
    });
  });
});
