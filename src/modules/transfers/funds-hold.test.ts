import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { InsufficientFundsError } from '../ledger/index.js';
import { ChargebackService } from './adjustments.js';
import type { AccountRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { PSP_OWNER, TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

const HOUR = 3_600_000;
const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const psp: AccountRecord = { id: 'psp-EUR', ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' };

const now = { value: Date.parse('2026-01-01T00:00:00.000Z') };
const clock: Clock = { now: () => new Date(now.value) };

let store: InMemoryStore;
let transfers: TransferService;
let topUps: TopUpService;
let chargebacks: ChargebackService;
let keys = 0;

const build = (holdMs?: number, holdAllowance?: bigint): void => {
  let n = 0;
  const deps = { uow: store.uow, clock, newId: () => `id-${String((n += 1))}` };
  transfers = new TransferService({
    ...deps,
    ...(holdMs === undefined ? {} : { holdMs }),
    ...(holdAllowance === undefined ? {} : { holdAllowance }),
  });
  topUps = new TopUpService(transfers);
  chargebacks = new ChargebackService(deps);
};
const topUp = async (id: string, cents: bigint): Promise<void> => {
  await topUps.credit({ id, walletId: alice.id, amount: money(cents, 'EUR') });
};
const pay = (
  cents: bigint,
  from: AccountRecord = alice,
  to: AccountRecord = bob,
): Promise<unknown> =>
  transfers.execute({
    ownerId: from.ownerId,
    idempotencyKey: `k-${String((keys += 1))}`,
    fromAccountId: from.id,
    toAccountId: to.id,
    amount: money(cents, 'EUR'),
  });

beforeEach(() => {
  now.value = Date.parse('2026-01-01T00:00:00.000Z');
  store = new InMemoryStore();
  store.seed(alice, 0n);
  store.seed(bob, 0n);
  store.seed(psp, 0n);
  build(HOUR);
});

describe('funds from a recent top-up are on hold', () => {
  it('refuses to spend them, says why, and moves nothing', async () => {
    await topUp('evt-1', 500n);

    await expect(pay(100n)).rejects.toThrow(/on hold/);
    await expect(pay(100n)).rejects.toBeInstanceOf(InsufficientFundsError);
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([500n, 0n]);
  });
  it('releases them exactly when the hold is over', async () => {
    await topUp('evt-1', 500n);

    now.value += HOUR - 1;
    await expect(pay(100n)).rejects.toBeInstanceOf(InsufficientFundsError);
    now.value += 1;
    await pay(100n);

    expect(store.balance(alice.id)).toBe(400n);
  });
  it('holds only the recent top-up: older money stays spendable', async () => {
    store.seed(alice, 1000n); // balance that predates any top-up record
    await topUp('evt-1', 500n);

    await pay(1000n);

    expect(store.balance(alice.id)).toBe(500n);
    await expect(pay(1n)).rejects.toBeInstanceOf(InsufficientFundsError);
  });
  it('releases each top-up on its own clock', async () => {
    await topUp('evt-1', 500n);
    now.value += 30 * 60_000;
    await topUp('evt-2', 300n);

    now.value += 30 * 60_000; // the first is 60 minutes old, the second 30
    await pay(500n);
    await expect(pay(1n)).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(store.balance(alice.id)).toBe(300n);
  });
  it('does not hold money that other users paid: only provider top-ups', async () => {
    store.seed(bob, 1000n);
    await pay(300n, bob, alice);

    await pay(300n, alice, bob);

    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([0n, 1000n]);
  });
  it('shrinks the hold by what the provider already took back', async () => {
    store.seed(alice, 1000n);
    await topUp('evt-1', 500n);
    await chargebacks.execute({
      eventId: 'cb-1',
      paymentEventId: 'evt-1',
      amount: money(200n, 'EUR'),
    });

    await pay(1000n);

    expect(store.balance(alice.id)).toBe(300n);
    await expect(pay(1n)).rejects.toBeInstanceOf(InsufficientFundsError);
  });
  it('never delays the top-up itself or the provider taking money back', async () => {
    await topUp('evt-1', 500n);
    await topUp('evt-2', 500n);

    await chargebacks.execute({
      eventId: 'cb-1',
      paymentEventId: 'evt-1',
      amount: money(500n, 'EUR'),
    });

    expect(store.balance(alice.id)).toBe(500n);
  });
  it('is off when no hold is configured', async () => {
    build();
    await topUp('evt-1', 500n);

    await pay(500n);

    expect(store.balance(alice.id)).toBe(0n);
  });
  it('still says plain "insufficient funds" when nothing is on hold', async () => {
    await expect(pay(1n)).rejects.toThrow(/^insufficient funds$/);
  });
});

describe('an allowance of recent top-up money that may be spent at once', () => {
  beforeEach(() => {
    build(HOUR, 200n);
  });

  it('lets a user spend up to the allowance from a fresh top-up, and holds the rest', async () => {
    await topUp('evt-1', 500n);

    await pay(200n);
    await expect(pay(1n)).rejects.toThrow(/on hold/);

    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([300n, 200n]);
  });
  it('does not hold a top-up that is smaller than the allowance', async () => {
    await topUp('evt-1', 150n);

    await pay(150n);

    expect(store.balance(alice.id)).toBe(0n);
  });
  it('counts all recent top-ups together against one allowance, not one allowance each', async () => {
    await topUp('evt-1', 150n);
    await topUp('evt-2', 150n);

    await pay(200n);
    await expect(pay(1n)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(store.balance(alice.id)).toBe(100n);
  });
  it('bounds what a chargeback can leave unrecovered: the allowance, not the whole top-up', async () => {
    await topUp('evt-1', 500n);
    await pay(200n);

    await chargebacks.execute({
      eventId: 'cb-1',
      paymentEventId: 'evt-1',
      amount: money(500n, 'EUR'),
    });

    expect(store.balance(alice.id)).toBe(-200n);
  });
});
