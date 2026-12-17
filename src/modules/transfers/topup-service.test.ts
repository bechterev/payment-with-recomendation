import { beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../shared/money.js';
import { IdempotencyConflictError, AccountNotFoundError, CurrencyMismatchError } from './errors.js';
import { PSP_OWNER, TopUpService, pspAccountId, type TopUpEvent } from './topup-service.js';
import { InMemoryStore } from './testing/in-memory.js';
import { TransferService } from './transfer-service.js';

let store: InMemoryStore;
let service: TopUpService;
let n: number;

beforeEach(() => {
  store = new InMemoryStore();
  n = 0;
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );
  store.seed({ id: 'w1', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 0n);
  service = new TopUpService(
    new TransferService({
      uow: store.uow,
      clock: { now: () => new Date(0) },
      newId: () => `id-${String((n += 1))}`,
    }),
  );
});
const event = (
  over: Partial<{ id: string; walletId: string; cents: bigint }> = {},
): TopUpEvent => ({
  id: over.id ?? 'evt_1',
  walletId: over.walletId ?? 'w1',
  amount: money(over.cents ?? 500n, 'EUR'),
});

describe('TopUpService', () => {
  it('credits only wallets: another external account is refused and nothing moves', async () => {
    store.seed({ id: 'ext-other', ownerId: 'system:other', kind: 'external', currency: 'EUR' }, 0n);

    await expect(service.credit(event({ walletId: 'ext-other' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    expect(store.balance('ext-other')).toBe(0n);
    expect(store.balance(pspAccountId('EUR'))).toBe(0n);
    expect(store.transferCount()).toBe(0);
  });
  it('refuses the provider account itself as the target', async () => {
    await expect(service.credit(event({ walletId: pspAccountId('EUR') }))).rejects.toThrow();
    expect(store.balance(pspAccountId('EUR'))).toBe(0n);
  });
  it('moves money from the PSP account into the wallet through the ledger', async () => {
    const result = await service.credit(event());

    expect(result.replayed).toBe(false);
    expect(store.balance('w1')).toBe(500n);
    expect(store.balance(pspAccountId('EUR'))).toBe(-500n);
    expect(store.entries()).toHaveLength(2);
  });
  it('credits a re-delivered event only once', async () => {
    await service.credit(event());
    const again = await service.credit(event());

    expect(again.replayed).toBe(true);
    expect(store.balance('w1')).toBe(500n);
    expect(store.transferCount()).toBe(1);
  });
  it('credits once under concurrent deliveries of the same event', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => service.credit(event())));

    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(store.balance('w1')).toBe(500n);
  });
  it('rejects the same event id carrying a different payload', async () => {
    await service.credit(event());

    await expect(service.credit(event({ cents: 600n }))).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
    expect(store.balance('w1')).toBe(500n);
  });
  it('credits different events separately', async () => {
    await service.credit(event({ id: 'evt_1' }));
    await service.credit(event({ id: 'evt_2' }));

    expect(store.balance('w1')).toBe(1000n);
  });
  it('fails for an unknown wallet and moves nothing', async () => {
    await expect(service.credit(event({ walletId: 'nope' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    expect(store.balance(pspAccountId('EUR'))).toBe(0n);
  });
  it('fails when the wallet currency differs from the event', async () => {
    store.seed({ id: 'wu', ownerId: 'alice', kind: 'wallet', currency: 'USD' }, 0n);

    await expect(service.credit(event({ walletId: 'wu' }))).rejects.toBeInstanceOf(
      CurrencyMismatchError,
    );
  });
  it('fails when the PSP account for the currency was never provisioned', async () => {
    store.seed({ id: 'wu', ownerId: 'alice', kind: 'wallet', currency: 'USD' }, 0n);

    await expect(
      service.credit({ id: 'evt_9', walletId: 'wu', amount: money(5n, 'USD') }),
    ).rejects.toBeInstanceOf(AccountNotFoundError);
  });
});
