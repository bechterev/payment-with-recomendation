import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { ChargebackService, RefundService } from './adjustments.js';
import { KycLimitError, KycService, parseKycPolicy } from './kyc.js';
import type { AccountRecord, KycPolicy } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { PSP_OWNER, TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const psp: AccountRecord = { id: 'psp-EUR', ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' };

/** Nobody verified can send; basic is capped per payment and per day; full is unlimited. */
const policy: KycPolicy = {
  none: { perTransferMinor: 0n, dailySendMinor: 0n },
  basic: { perTransferMinor: 500n, dailySendMinor: 800n },
  full: {},
};
const now = { value: Date.parse('2026-01-01T12:00:00.000Z') };
const clock: Clock = { now: () => new Date(now.value) };

let store: InMemoryStore;
let transfers: TransferService;
let kyc: KycService;
let keys = 0;

const build = (withPolicy: KycPolicy | 'none' = policy): void => {
  let n = 0;
  const deps = { uow: store.uow, clock, newId: () => `id-${String((n += 1))}` };
  transfers = new TransferService({
    ...deps,
    ...(withPolicy === 'none' ? {} : { kyc: withPolicy }),
  });
  kyc = new KycService({ ...deps, ...(withPolicy === 'none' ? {} : { policy: withPolicy }) });
};
const pay = (
  cents: bigint,
  key = `k-${String((keys += 1))}`,
  from = alice,
  to = bob,
): ReturnType<TransferService['execute']> =>
  transfers.execute({
    ownerId: from.ownerId,
    idempotencyKey: key,
    fromAccountId: from.id,
    toAccountId: to.id,
    amount: money(cents, 'EUR'),
  });
const level = (userId: string, to: 'none' | 'basic' | 'full'): Promise<unknown> =>
  kyc.set({ operatorId: 'ops-1', userId, level: to });

beforeEach(() => {
  now.value = Date.parse('2026-01-01T12:00:00.000Z');
  store = new InMemoryStore();
  store.seed(alice, 10_000n);
  store.seed(bob, 10_000n);
  store.seed(psp, 0n);
  build();
});

describe('without a policy', () => {
  it('limits nobody: this is how the service behaved before KYC existed', async () => {
    build('none');

    await pay(9_000n);

    expect(store.balance(alice.id)).toBe(1_000n);
  });
});

describe('the level decides what a user may send', () => {
  it('starts everyone at "none", which sends nothing here, and moves nothing when refused', async () => {
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);

    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([10_000n, 10_000n]);
  });
  it('names the level and the limit in the refusal, not the numbers of the policy', async () => {
    await level('alice', 'basic');

    await expect(pay(501n)).rejects.toThrow(/basic/);
    await expect(pay(501n)).rejects.toThrow(/per payment/);
  });
  it('caps a single payment at the level limit, exactly', async () => {
    await level('alice', 'basic');

    await pay(500n);
    await expect(pay(501n)).rejects.toBeInstanceOf(KycLimitError);
  });
  it('caps what is sent in a day, adding up payments, exactly', async () => {
    await level('alice', 'basic');

    await pay(500n);
    await pay(300n);
    await expect(pay(1n)).rejects.toThrow(/per day/);

    expect(store.balance(alice.id)).toBe(9_200n);
  });
  it('starts a new count on the next UTC day, not 24 hours later', async () => {
    await level('alice', 'basic');
    now.value = Date.parse('2026-01-01T23:59:59.999Z');
    await pay(500n);
    await pay(300n);
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);

    now.value += 1;
    await pay(500n);

    expect(store.balance(alice.id)).toBe(8_700n);
  });
  it('counts a day per user: one user using up the limit does not touch another', async () => {
    await level('alice', 'basic');
    await level('bob', 'basic');
    await pay(500n);
    await pay(300n);

    await pay(500n, undefined, bob, alice);
  });
  it('lets a fully verified user send what the balance allows', async () => {
    await level('alice', 'full');

    await pay(9_000n);

    expect(store.balance(alice.id)).toBe(1_000n);
  });
  it('takes effect at once in both directions', async () => {
    await level('alice', 'full');
    await pay(900n);

    await level('alice', 'none');
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);
    await level('alice', 'basic');
    await pay(1n);
  });
});

describe('what a refused or failed payment costs the daily limit', () => {
  beforeEach(async () => {
    await level('alice', 'basic');
  });

  it('nothing: a refusal for the per-payment limit does not use the day', async () => {
    await expect(pay(501n)).rejects.toBeInstanceOf(KycLimitError);

    await pay(500n);
    await pay(300n);
  });
  it('nothing: a payment that fails for lack of money does not use the day', async () => {
    store.seed(alice, 100n);
    await expect(pay(400n)).rejects.toThrow(/insufficient/);

    store.seed(alice, 10_000n);
    await pay(500n);
    await pay(300n);
  });
  it('nothing: repeating a request with the same key replays it and does not count twice', async () => {
    await pay(500n, 'same');
    await pay(500n, 'same');

    await pay(300n);
    expect(store.balance(alice.id)).toBe(9_200n);
  });
});

describe('what is not limited', () => {
  it('money coming in: provider top-ups reach a user who is not verified', async () => {
    const topUps = new TopUpService(transfers);

    await topUps.credit({ id: 'evt-1', walletId: alice.id, amount: money(5_000n, 'EUR') });

    expect(store.balance(alice.id)).toBe(15_000n);
  });
  it('corrections: a refund by the recipient and a chargeback by the provider still go through', async () => {
    await level('alice', 'basic');
    const deps = { uow: store.uow, clock, newId: () => `c-${String((keys += 1))}` };
    const paid = (await pay(500n)).transfer.id;
    await new TopUpService(transfers).credit({
      id: 'evt-9',
      walletId: alice.id,
      amount: money(5_000n, 'EUR'),
    });
    await level('alice', 'none');

    await new RefundService(deps).execute({
      ownerId: 'bob',
      idempotencyKey: 'rf-1',
      transferId: paid,
    });
    await new ChargebackService(deps).execute({
      eventId: 'cb-1',
      paymentEventId: 'evt-9',
      amount: money(5_000n, 'EUR'),
    });

    expect(store.balance(alice.id)).toBe(10_000n);
  });
});

describe('KycService', () => {
  it('reports the level and the limits that go with it', async () => {
    await level('alice', 'basic');

    expect(await kyc.status('alice')).toEqual({
      userId: 'alice',
      level: 'basic',
      limits: { perTransferMinor: 500n, dailySendMinor: 800n },
    });
    expect(await kyc.status('carol')).toMatchObject({
      level: 'none',
      limits: { dailySendMinor: 0n },
    });
  });
  it('reports no limits for a fully verified user, or when there is no policy', async () => {
    await level('alice', 'full');
    expect((await kyc.status('alice')).limits).toEqual({});

    build('none');
    expect((await kyc.status('alice')).limits).toEqual({});
  });
  it('records who set the level and when', async () => {
    const result = await kyc.set({ operatorId: 'ops-7', userId: 'alice', level: 'full' });

    expect(result).toMatchObject({ userId: 'alice', level: 'full', setBy: 'ops-7' });
    expect(result.setAt).toEqual(new Date(now.value));
  });
  it('does not let an operator verify a provider account or something that is not a user id', async () => {
    await expect(level('system:psp', 'full')).rejects.toThrow(/user id/);
    await expect(level('a b', 'full')).rejects.toThrow(/user id/);
  });
});

describe('parseKycPolicy', () => {
  const ok =
    '{"none":{"perTransfer":"0","dailySend":"0"},"basic":{"perTransfer":"500","dailySend":"800"},"full":{}}';

  it('reads the limits of every level as minor units', () => {
    expect(parseKycPolicy(ok)).toEqual({ policy });
  });
  it('treats a missing limit as no limit', () => {
    const parsed = parseKycPolicy('{"none":{},"basic":{},"full":{}}');

    expect(parsed).toEqual({ policy: { none: {}, basic: {}, full: {} } });
  });
  it.each([
    ['not JSON', 'nope', /JSON/],
    ['a level missing', '{"none":{},"basic":{}}', /full/],
    ['an unknown level', '{"none":{},"basic":{},"full":{},"vip":{}}', /vip/],
    ['an unknown limit', '{"none":{"weekly":"1"},"basic":{},"full":{}}', /weekly/],
    [
      'an amount that is not digits',
      '{"none":{"dailySend":"1.5"},"basic":{},"full":{}}',
      /dailySend/,
    ],
    ['a number instead of text', '{"none":{"dailySend":5},"basic":{},"full":{}}', /dailySend/],
    [
      'more than 18 digits',
      `{"none":{"dailySend":"${'9'.repeat(19)}"},"basic":{},"full":{}}`,
      /dailySend/,
    ],
  ])('refuses %s', (_name, text, message) => {
    const parsed = parseKycPolicy(text);

    expect('error' in parsed && parsed.error).toMatch(message);
  });
  it.each([
    [
      'a higher level with a lower daily limit',
      '{"none":{},"basic":{"dailySend":"100"},"full":{"dailySend":"50"}}',
    ],
    [
      'unlimited below limited',
      '{"none":{},"basic":{"perTransfer":"100"},"full":{"perTransfer":"100"}}',
    ],
    [
      'basic stricter than none',
      '{"none":{"perTransfer":"500"},"basic":{"perTransfer":"100"},"full":{}}',
    ],
  ])('refuses %s: more verification must never allow less', (_name, text) => {
    const parsed = parseKycPolicy(text);

    expect('error' in parsed && parsed.error).toMatch(/more verification/);
  });
});
