import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import { balanceOf, InsufficientFundsError, type LedgerEntry } from '../../ledger/index.js';
import { ChargebackService, RefundService, ReversalService } from '../adjustments.js';
import { NotReversibleError, RefundTooLargeError } from '../errors.js';
import { PSP_OWNER, TopUpService } from '../topup-service.js';
import { TransferService } from '../transfer-service.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';
import { MongoUnitOfWork } from './unit-of-work.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let c: Collections;
let transfers: TransferService;
let refunds: RefundService;
let reversals: ReversalService;
let chargebacks: ChargebackService;
let topUps: TopUpService;

const balanceDoc = async (id: string): Promise<bigint> =>
  (await c.accounts.findOne({ _id: id }))?.balance ?? 0n;
const ledger = async (): Promise<LedgerEntry[]> =>
  (await c.ledgerEntries.find().toArray()).map((d) => ({
    transferId: d.transferId,
    accountId: d.accountId,
    direction: d.direction,
    amount: money(d.amount, d.currency),
  }));
let keyCounter = 0;
const nextKey = (): string => `k-${String((keyCounter += 1))}`;
/** alice pays bob 400. */
const pay = async (): Promise<string> =>
  (
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: money(400n, 'EUR'),
    })
  ).transfer.id;
const refund = (transferId: string, cents?: bigint): ReturnType<RefundService['execute']> =>
  refunds.execute({
    ownerId: 'bob',
    idempotencyKey: nextKey(),
    transferId,
    ...(cents === undefined ? {} : { amount: money(cents, 'EUR') }),
  });
const reverse = (transferId: string, operatorId = 'ops'): ReturnType<ReversalService['execute']> =>
  reversals.execute({ operatorId, idempotencyKey: nextKey(), transferId, reason: 'test' });

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  c = collectionsOf(db);
  await ensureIndexes(db);
  const base = { kind: 'wallet', currency: 'EUR', createdAt: new Date(0) } as const;
  await c.accounts.insertMany([
    { ...base, _id: 'acc-alice', ownerId: 'alice', balance: 1000n },
    { ...base, _id: 'acc-bob', ownerId: 'bob', balance: 0n },
    { ...base, _id: 'acc-carol', ownerId: 'carol', balance: 0n },
    { ...base, _id: 'psp-EUR', ownerId: PSP_OWNER, kind: 'external', balance: 0n },
  ]);
  const deps = {
    uow: new MongoUnitOfWork(client, db),
    clock: systemClock,
    newId: () => randomUUID(),
  };
  transfers = new TransferService(deps);
  refunds = new RefundService(deps);
  reversals = new ReversalService(deps);
  chargebacks = new ChargebackService(deps);
  topUps = new TopUpService(transfers);
});

describe('refunds on MongoDB', () => {
  it('moves the money back and records the refunded total on the payment', async () => {
    const original = await pay();

    const { transfer } = await refund(original, 150n);

    expect(transfer).toMatchObject({ kind: 'refund', relatedTransferId: original });
    expect([await balanceDoc('acc-alice'), await balanceDoc('acc-bob')]).toEqual([750n, 250n]);
    expect((await c.transfers.findOne({ _id: original }))?.refundedMinor).toBe(150n);
    const entries = await ledger();
    expect(balanceOf('acc-alice', 'EUR', entries)).toBe((await balanceDoc('acc-alice')) - 1000n);
  });
  it('lets only what is left through when many refunds race (the update is conditional)', async () => {
    const original = await pay();

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => refund(original, 100n)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(RefundTooLargeError);
    }
    expect((await c.transfers.findOne({ _id: original }))?.refundedMinor).toBe(400n);
    expect([await balanceDoc('acc-alice'), await balanceDoc('acc-bob')]).toEqual([1000n, 0n]);
  });
  it('rolls the refunded total back when the recipient cannot cover the refund', async () => {
    const original = await pay();
    await transfers.execute({
      ownerId: 'bob',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-bob',
      toAccountId: 'acc-carol',
      amount: money(400n, 'EUR'),
    });

    await expect(refund(original)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect((await c.transfers.findOne({ _id: original }))?.refundedMinor).toBeUndefined();
    expect(await c.transfers.countDocuments({ kind: 'refund' })).toBe(0);
  });
  it('replays the same key without a second refund', async () => {
    const original = await pay();
    const key = nextKey();
    const command = { ownerId: 'bob', idempotencyKey: key, transferId: original };

    const first = await refunds.execute(command);
    const again = await refunds.execute(command);

    expect(again).toMatchObject({ replayed: true, transfer: { id: first.transfer.id } });
    expect(await balanceDoc('acc-alice')).toBe(1000n);
  });
  it('treats an old payment without the new fields as an ordinary, unrefunded payment', async () => {
    await c.transfers.insertOne({
      _id: 'legacy',
      ownerId: 'alice',
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: 100n,
      currency: 'EUR',
      status: 'completed',
      createdAt: new Date(0),
    });
    await c.accounts.updateOne({ _id: 'acc-bob' }, { $set: { balance: 100n } });

    const { transfer } = await refund('legacy', 40n);

    expect(transfer.amount).toEqual(money(40n, 'EUR'));
    expect((await c.transfers.findOne({ _id: 'legacy' }))?.refundedMinor).toBe(40n);
  });
});

describe('reversals on MongoDB', () => {
  it('marks the payment reversed and returns the money; the original ledger entries stay', async () => {
    const original = await pay();
    const before = (await ledger()).filter((e) => e.transferId === original);

    const { transfer } = await reverse(original);

    expect(transfer).toMatchObject({
      kind: 'reversal',
      relatedTransferId: original,
      reason: 'test',
    });
    expect((await c.transfers.findOne({ _id: original }))?.status).toBe('reversed');
    expect([await balanceDoc('acc-alice'), await balanceDoc('acc-bob')]).toEqual([1000n, 0n]);
    expect((await ledger()).filter((e) => e.transferId === original)).toEqual(before);
  });
  it('reverses once when two operators race', async () => {
    const original = await pay();

    const results = await Promise.allSettled([
      reverse(original, 'ops-1'),
      reverse(original, 'ops-2'),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected');
    expect(failed?.status === 'rejected' && failed.reason).toBeInstanceOf(NotReversibleError);
    expect([await balanceDoc('acc-alice'), await balanceDoc('acc-bob')]).toEqual([1000n, 0n]);
    expect(await c.transfers.countDocuments({ kind: 'reversal' })).toBe(1);
  });
  it('refuses to reverse a payment that was partly refunded', async () => {
    const original = await pay();
    await refund(original, 100n);

    await expect(reverse(original)).rejects.toBeInstanceOf(NotReversibleError);
    expect((await c.transfers.findOne({ _id: original }))?.status).toBe('completed');
  });
  it('does not let a refund and a reversal both succeed when they race', async () => {
    const original = await pay();

    const results = await Promise.allSettled([refund(original, 100n), reverse(original)]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const doc = await c.transfers.findOne({ _id: original });
    const refunded = doc?.refundedMinor ?? 0n;
    expect(doc?.status === 'reversed' && refunded > 0n).toBe(false);
  });
});

describe('chargebacks on MongoDB', () => {
  const chargeback = (
    eventId: string,
    cents: bigint,
    paymentEventId = 'evt-1',
  ): ReturnType<ChargebackService['execute']> =>
    chargebacks.execute({ eventId, paymentEventId, amount: money(cents, 'EUR') });
  const topUp = async (): Promise<void> => {
    await topUps.credit({ id: 'evt-1', walletId: 'acc-carol', amount: money(500n, 'EUR') });
  };

  it('takes the money back, keeps the ledger balanced and marks how much was charged back', async () => {
    await topUp();

    const { transfer } = await chargeback('cb-1', 200n);

    expect([await balanceDoc('acc-carol'), await balanceDoc('psp-EUR')]).toEqual([300n, -300n]);
    expect(transfer.kind).toBe('chargeback');
    const entries = await ledger();
    expect(balanceOf('acc-carol', 'EUR', entries)).toBe(300n);
    expect(balanceOf('psp-EUR', 'EUR', entries)).toBe(-300n);
    const original = await c.transfers.findOne({ _id: transfer.relatedTransferId ?? '' });
    expect(original).toMatchObject({ status: 'completed', refundedMinor: 200n });
  });
  it('lets the wallet go below zero, and then refuses its own payments', async () => {
    await topUp();
    await transfers.execute({
      ownerId: 'carol',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-carol',
      toAccountId: 'acc-bob',
      amount: money(300n, 'EUR'),
    });

    await chargeback('cb-1', 500n);

    expect(await balanceDoc('acc-carol')).toBe(-300n);
    await expect(
      transfers.execute({
        ownerId: 'carol',
        idempotencyKey: nextKey(),
        fromAccountId: 'acc-carol',
        toAccountId: 'acc-bob',
        amount: money(1n, 'EUR'),
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(await balanceDoc('acc-carol')).toBe(-300n);
  });
  it('replays a re-delivered chargeback without taking the money twice', async () => {
    await topUp();
    const first = await chargeback('cb-1', 200n);

    const again = await chargeback('cb-1', 200n);

    expect(again.replayed).toBe(true);
    expect(again.transfer.id).toBe(first.transfer.id);
    expect(await balanceDoc('acc-carol')).toBe(300n);
    expect(await c.transfers.countDocuments({ kind: 'chargeback' })).toBe(1);
  });
  it('never charges back more than was paid, even when different events race', async () => {
    await topUp();

    const results = await Promise.allSettled([
      chargeback('cb-1', 300n),
      chargeback('cb-2', 300n),
      chargeback('cb-3', 300n),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason as unknown)).toEqual([
      expect.any(RefundTooLargeError),
      expect.any(RefundTooLargeError),
    ]);
    expect(await balanceDoc('acc-carol')).toBe(200n);
  });
});

describe('funds hold on MongoDB', () => {
  const HOUR = 3_600_000;
  const now = { value: Date.parse('2026-01-01T00:00:00.000Z') };
  let held: TransferService;
  let heldTopUps: TopUpService;
  let heldChargebacks: ChargebackService;
  let n = 0;

  beforeEach(() => {
    now.value = Date.parse('2026-01-01T00:00:00.000Z');
    const deps = {
      uow: new MongoUnitOfWork(client, db),
      clock: { now: () => new Date(now.value) },
      newId: () => randomUUID(),
    };
    held = new TransferService({ ...deps, holdMs: HOUR });
    heldTopUps = new TopUpService(held);
    heldChargebacks = new ChargebackService(deps);
  });
  const topUpAlice = (id: string, cents: bigint): Promise<unknown> =>
    heldTopUps.credit({ id, walletId: 'acc-alice', amount: money(cents, 'EUR') });
  const payFromAlice = (cents: bigint): Promise<unknown> =>
    held.execute({
      ownerId: 'alice',
      idempotencyKey: `hold-${String((n += 1))}`,
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: money(cents, 'EUR'),
    });

  it('keeps the money that arrived from the provider less than an hour ago', async () => {
    await topUpAlice('evt-h1', 500n); // alice: 1000 of her own + 500 on hold

    await payFromAlice(1000n);
    await expect(payFromAlice(1n)).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(await balanceDoc('acc-alice')).toBe(500n);
  });
  it('releases it when the hold is over, to the millisecond', async () => {
    await topUpAlice('evt-h1', 500n);
    await payFromAlice(1000n);

    now.value += HOUR - 1;
    await expect(payFromAlice(1n)).rejects.toBeInstanceOf(InsufficientFundsError);
    now.value += 1;
    await payFromAlice(500n);

    expect(await balanceDoc('acc-alice')).toBe(0n);
  });
  it('lets a wallet spend the allowance from a fresh top-up and holds the rest', async () => {
    const withAllowance = new TransferService({
      uow: new MongoUnitOfWork(client, db),
      clock: { now: () => new Date(now.value) },
      newId: () => randomUUID(),
      holdMs: HOUR,
      holdAllowance: 200n,
    });
    await topUpAlice('evt-h1', 500n); // alice: 1000 of her own + 500 on hold, 200 of it spendable

    await withAllowance.execute({
      ownerId: 'alice',
      idempotencyKey: 'allow-1',
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: money(1200n, 'EUR'),
    });
    await expect(
      withAllowance.execute({
        ownerId: 'alice',
        idempotencyKey: 'allow-2',
        fromAccountId: 'acc-alice',
        toAccountId: 'acc-bob',
        amount: money(1n, 'EUR'),
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);

    expect(await balanceDoc('acc-alice')).toBe(300n);
  });
  it('holds less after the provider took part of it back', async () => {
    await topUpAlice('evt-h1', 500n);
    await heldChargebacks.execute({
      eventId: 'cb-h1',
      paymentEventId: 'evt-h1',
      amount: money(200n, 'EUR'),
    });

    await payFromAlice(1000n);

    expect(await balanceDoc('acc-alice')).toBe(300n);
    await expect(payFromAlice(1n)).rejects.toBeInstanceOf(InsufficientFundsError);
  });
  it('does not hold what other users paid', async () => {
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: money(400n, 'EUR'),
    });
    await held.execute({
      ownerId: 'bob',
      idempotencyKey: nextKey(),
      fromAccountId: 'acc-bob',
      toAccountId: 'acc-alice',
      amount: money(400n, 'EUR'),
    });

    await payFromAlice(1000n);

    expect(await balanceDoc('acc-alice')).toBe(0n);
  });
});
