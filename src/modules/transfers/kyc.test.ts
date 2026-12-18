import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { ChargebackService, RefundService } from './adjustments.js';
import {
  KycApprovalRequiredError,
  KycNotAnUpgradeError,
  KycRequestDecidedError,
  KycRequestNotFoundError,
  KycRequestPendingError,
  SameOperatorError,
} from './errors.js';
import { KycLimitError, KycService, parseKycPolicy } from './kyc.js';
import type { AccountRecord, KycLevel, KycPolicy } from './ports.js';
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
const ORDER = ['none', 'basic', 'full'] as const;
/** Gets a user to a level the way an operator would: lowering at once, raising with a second operator. */
const level = async (userId: string, to: (typeof ORDER)[number]): Promise<void> => {
  const current = (await kyc.status(userId)).level;
  if (ORDER.indexOf(to) > ORDER.indexOf(current)) {
    const asked = await kyc.request({ operatorId: 'ops-1', userId, level: to });
    await kyc.approve({ operatorId: 'ops-2', requestId: asked.id });
  } else {
    await kyc.set({ operatorId: 'ops-1', userId, level: to });
  }
};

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
    await level('alice', 'full');

    const result = await kyc.set({ operatorId: 'ops-7', userId: 'alice', level: 'basic' });

    expect(result).toMatchObject({ userId: 'alice', level: 'basic', setBy: 'ops-7' });
    expect(result.setAt).toEqual(new Date(now.value));
  });
  it('does not let an operator verify a provider account or something that is not a user id', async () => {
    for (const userId of ['system:psp', 'a b']) {
      await expect(kyc.request({ operatorId: 'ops-1', userId, level: 'full' })).rejects.toThrow(
        /user id/,
      );
      await expect(kyc.set({ operatorId: 'ops-1', userId, level: 'none' })).rejects.toThrow(
        /user id/,
      );
    }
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

describe('raising a level needs a second operator', () => {
  const ask = (
    userId = 'alice',
    to: 'basic' | 'full' = 'basic',
    operatorId = 'ops-1',
  ): ReturnType<KycService['request']> => kyc.request({ operatorId, userId, level: to });
  const approve = (requestId: string, operatorId = 'ops-2'): ReturnType<KycService['approve']> =>
    kyc.approve({ operatorId, requestId });

  it('refuses to raise a level directly, and changes nothing', async () => {
    await expect(
      kyc.set({ operatorId: 'ops-1', userId: 'alice', level: 'full' }),
    ).rejects.toBeInstanceOf(KycApprovalRequiredError);

    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('lowers or keeps a level at once, by any operator', async () => {
    await level('alice', 'full');

    await kyc.set({ operatorId: 'ops-3', userId: 'alice', level: 'basic' });
    expect((await kyc.status('alice')).level).toBe('basic');
    await kyc.set({ operatorId: 'ops-3', userId: 'alice', level: 'basic' });
    expect((await kyc.status('alice')).level).toBe('basic');
  });
  it('records a pending request and changes nothing for the user', async () => {
    const request = await ask('alice', 'full');

    expect(request).toMatchObject({
      userId: 'alice',
      level: 'full',
      requestedBy: 'ops-1',
      status: 'pending',
    });
    expect((await kyc.status('alice')).level).toBe('none');
    await expect(pay(1n)).rejects.toBeInstanceOf(KycLimitError);
  });
  it('raises the level when a different operator approves, and records both', async () => {
    const request = await ask('alice', 'basic');

    const { request: decided, record } = await approve(request.id, 'ops-2');

    expect(decided).toMatchObject({ status: 'approved', decidedBy: 'ops-2', requestedBy: 'ops-1' });
    expect(record).toMatchObject({ userId: 'alice', level: 'basic', setBy: 'ops-2' });
    await pay(100n);
  });
  it('refuses the operator who asked, and leaves the request pending', async () => {
    const request = await ask();

    await expect(approve(request.id, 'ops-1')).rejects.toBeInstanceOf(SameOperatorError);

    expect((await kyc.list('pending')).map((r) => r.id)).toEqual([request.id]);
    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('lets only one of two approvers at once decide it', async () => {
    const request = await ask();

    const results = await Promise.allSettled([
      approve(request.id, 'ops-2'),
      approve(request.id, 'ops-3'),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof KycRequestDecidedError),
    ).toHaveLength(1);
  });
  it('refuses to approve what was already decided, or what does not exist', async () => {
    const request = await ask();
    await approve(request.id);

    await expect(approve(request.id, 'ops-3')).rejects.toBeInstanceOf(KycRequestDecidedError);
    await expect(approve('nope')).rejects.toBeInstanceOf(KycRequestNotFoundError);
  });
  it('allows one pending request per user, and another once it is decided', async () => {
    const first = await ask('alice', 'basic');

    await expect(ask('alice', 'full', 'ops-3')).rejects.toBeInstanceOf(KycRequestPendingError);
    await ask('bob', 'basic');
    await kyc.reject({ operatorId: 'ops-2', requestId: first.id });
    await ask('alice', 'full', 'ops-3');
  });
  it('refuses a request that is not an upgrade', async () => {
    await level('alice', 'basic');

    await expect(ask('alice', 'basic')).rejects.toBeInstanceOf(KycNotAnUpgradeError);
  });
  it('lets any operator reject, including the one who asked, and a rejected request cannot be approved', async () => {
    const request = await ask();

    const rejected = await kyc.reject({
      operatorId: 'ops-1',
      requestId: request.id,
      note: 'mistake',
    });

    expect(rejected).toMatchObject({ status: 'rejected', decidedBy: 'ops-1', note: 'mistake' });
    await expect(approve(request.id)).rejects.toBeInstanceOf(KycRequestDecidedError);
    await expect(kyc.reject({ operatorId: 'ops-2', requestId: request.id })).rejects.toBeInstanceOf(
      KycRequestDecidedError,
    );
    await expect(kyc.reject({ operatorId: 'ops-2', requestId: 'nope' })).rejects.toBeInstanceOf(
      KycRequestNotFoundError,
    );
  });
  it('lists requests newest first, optionally by status', async () => {
    const a = await ask('alice');
    now.value += 1000;
    const b = await ask('bob');
    await kyc.reject({ operatorId: 'ops-2', requestId: a.id });

    expect((await kyc.list(undefined)).map((r) => r.id)).toEqual([b.id, a.id]);
    expect((await kyc.list('pending')).map((r) => r.id)).toEqual([b.id]);
    expect((await kyc.list('rejected')).map((r) => r.id)).toEqual([a.id]);
  });
});

describe('applyProviderEvent', () => {
  const at = (ms: number): Date => new Date(now.value + ms);
  const event = (
    level: KycLevel,
    occurredAt = at(0),
    userId = 'alice',
  ): { userId: string; level: KycLevel; occurredAt: Date } => ({
    userId,
    level,
    occurredAt,
  });

  beforeEach(() => {
    store = new InMemoryStore();
    build();
  });

  it('sets the level and records the provider as the source', async () => {
    expect(await kyc.applyProviderEvent(event('full'))).toEqual({ status: 'applied' });

    const record = await store.uow.run((tx) => tx.kyc.get('alice'));
    expect(record).toEqual({
      userId: 'alice',
      level: 'full',
      setBy: 'provider:kyc',
      setAt: at(0),
    });
  });
  it('lowers a level without a second operator', async () => {
    await kyc.applyProviderEvent(event('full', at(0)));
    await kyc.applyProviderEvent(event('none', at(1000)));

    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('ignores an event older than the current level, however it arrives', async () => {
    await kyc.applyProviderEvent(event('none', at(1000)));

    expect(await kyc.applyProviderEvent(event('full', at(500)))).toEqual({ status: 'stale' });
    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('ignores a re-delivery of the same event', async () => {
    await kyc.applyProviderEvent(event('basic', at(0)));

    expect(await kyc.applyProviderEvent(event('basic', at(0)))).toEqual({ status: 'stale' });
  });
  it('does not let an old event undo a later operator decision', async () => {
    await kyc.applyProviderEvent(event('basic', at(0)));
    const earlier = at(500);
    now.value += 1000;
    await kyc.set({ operatorId: 'ops-1', userId: 'alice', level: 'none' });

    expect(await kyc.applyProviderEvent(event('full', earlier))).toEqual({ status: 'stale' });
    expect((await kyc.status('alice')).level).toBe('none');
  });
  it('lets an event that is newer than an operator decision win', async () => {
    await kyc.set({ operatorId: 'ops-1', userId: 'alice', level: 'none' });

    await kyc.applyProviderEvent(event('basic', at(1000)));

    expect((await kyc.status('alice')).level).toBe('basic');
  });
  it('rejects a pending request that the event overtakes, so approving it cannot move the level back', async () => {
    const asked = await kyc.request({ operatorId: 'ops-1', userId: 'alice', level: 'basic' });

    await kyc.applyProviderEvent(event('full', at(1000)));

    const [stored] = await kyc.list('rejected');
    expect(stored).toMatchObject({
      id: asked.id,
      status: 'rejected',
      decidedBy: 'provider:kyc',
      note: 'superseded by the verification provider',
    });
    await expect(kyc.approve({ operatorId: 'ops-2', requestId: asked.id })).rejects.toBeInstanceOf(
      KycRequestDecidedError,
    );
    expect((await kyc.status('alice')).level).toBe('full');
  });
  it('leaves other users requests alone', async () => {
    const other = await kyc.request({ operatorId: 'ops-1', userId: 'bob', level: 'basic' });

    await kyc.applyProviderEvent(event('full', at(1000), 'alice'));

    expect(await kyc.list('pending')).toEqual([other]);
  });
  it('refuses a user id that cannot belong to a person', async () => {
    await expect(kyc.applyProviderEvent(event('full', at(0), 'system:psp'))).rejects.toThrow(
      'not a valid user id',
    );
  });
  it('applies the new level to payments straight away', async () => {
    store.seed(alice, 10_000n);
    store.seed(bob, 0n);
    await expect(pay(100n)).rejects.toBeInstanceOf(KycLimitError);

    await kyc.applyProviderEvent(event('full', at(1000)));

    await expect(pay(100n)).resolves.toBeDefined();
  });
});
