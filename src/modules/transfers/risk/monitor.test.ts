import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import type { AccountRecord, KycPolicy, TransferRecord } from '../ports.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { pspAccountId, PSP_OWNER } from '../topup-service.js';
import { TransferService } from '../transfer-service.js';
import { InMemoryRiskCaseStore, InMemoryRiskStore } from './memory-store.js';
import { RiskMonitor, type RiskOutcome } from './monitor.js';
import { DEFAULT_RISK_PARAMS } from './params.js';
import { PRIMARY_RULES_VERSION, type RulesVersion } from './rules.js';

const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('w-alice', 'alice');
const bob = wallet('w-bob', 'bob');
const psp: AccountRecord = {
  id: pspAccountId('EUR'),
  ownerId: PSP_OWNER,
  kind: 'external',
  currency: 'EUR',
};
const policy: KycPolicy = { none: {}, basic: { perTransferMinor: 50_000n }, full: {} };

const time = { now: Date.parse('2026-03-01T12:00:00.000Z') };
const clock: Clock = { now: () => new Date(time.now) };

let store: InMemoryStore;
let risk: InMemoryRiskStore;
let outcomes: { outcome: RiskOutcome; error?: unknown }[];
let monitor: RiskMonitor;
let transfers: TransferService;
let n = 0;
let cases: InMemoryRiskCaseStore;
let opened = 0;

const build = (
  over: {
    failStore?: boolean;
    withPolicy?: boolean;
    versions?: readonly RulesVersion[];
    reviewFrom?: 'medium' | 'high';
    recipientPaging?: { page: number; maxPages: number };
  } = {},
): void => {
  risk = new InMemoryRiskStore();
  outcomes = [];
  monitor = new RiskMonitor({
    accounts: store.accounts,
    history: store.history,
    uow: store.uow,
    store:
      over.failStore === true
        ? { save: () => Promise.reject(new Error('disk full')), find: risk.find.bind(risk) }
        : risk,
    clock,
    params: DEFAULT_RISK_PARAMS,
    ...(over.versions === undefined ? {} : { versions: over.versions }),
    ...(over.recipientPaging === undefined ? {} : { recipientPaging: over.recipientPaging }),
    ...(over.withPolicy === true ? { kycPolicy: policy } : {}),
    ...(over.reviewFrom === undefined ? {} : { review: { cases, from: over.reviewFrom } }),
    caseOpened: () => (opened += 1),
    report: (outcome, error) =>
      outcomes.push({ outcome, ...(error === undefined ? {} : { error }) }),
  });
  transfers = new TransferService({
    uow: store.uow,
    clock,
    newId: () => `t-${String((n += 1))}`,
    onCompleted: (t) => monitor.observe(t),
  });
};
const pay = (cents: bigint, from = alice, to = bob): ReturnType<TransferService['execute']> =>
  transfers.execute({
    ownerId: from.ownerId,
    idempotencyKey: `k-${String((n += 1))}`,
    fromAccountId: from.id,
    toAccountId: to.id,
    amount: money(cents, 'EUR'),
  });

beforeEach(() => {
  n = 0;
  opened = 0;
  cases = new InMemoryRiskCaseStore();
  time.now = Date.parse('2026-03-01T12:00:00.000Z');
  store = new InMemoryStore();
  store.seed(psp, 0n);
  store.seed(alice, 10_000_000n, new Date(time.now - 100 * 24 * 3_600_000));
  store.seed(bob, 0n, new Date(time.now - 100 * 24 * 3_600_000));
  build();
});

describe('RiskMonitor', () => {
  it('stores an assessment for a payment: score, reasons, every feature, and what produced it', async () => {
    const { transfer } = await pay(150_000n); // a large payment to someone new

    const [stored] = await risk.find({ transferId: transfer.id, limit: 5 });

    expect(stored).toMatchObject({
      transferId: transfer.id,
      userId: 'alice',
      currency: 'EUR',
      score: 30,
      bucket: 'medium',
      rulesVersion: PRIMARY_RULES_VERSION,
      computedAt: new Date(time.now),
    });
    expect(stored?.reasons.map((r) => r.code)).toEqual(['new_payee_large']);
    expect(stored?.features).toMatchObject({
      amountMinor: '150000',
      newPayee: true,
      kycLevel: 'none',
    });
    expect(stored?.paramsHash).toMatch(/^[0-9a-f]{16}$/);
    expect(outcomes).toEqual([{ outcome: 'medium' }]);
  });
  it('sees the history: a second payment to the same payee is no longer to someone new', async () => {
    await pay(1_000n);
    time.now += 60_000;

    const { transfer } = await pay(1_000n);

    const [stored] = await risk.find({ transferId: transfer.id, limit: 5 });
    expect(stored?.features).toMatchObject({ newPayee: false, priorCount: 1 });
  });
  it('knows the sender level and its limit: payments just under it add up to structuring', async () => {
    build({ withPolicy: true });
    await store.uow.run((tx) =>
      tx.kyc.set({ userId: 'alice', level: 'basic', setBy: 'ops', setAt: new Date(time.now) }),
    );

    for (let i = 0; i < 3; i += 1) {
      time.now += 60_000;
      await pay(48_000n);
    }

    const all = await risk.find({ userId: 'alice', limit: 10 });
    expect(all.map((a) => a.features['nearLimitCount'])).toEqual([3, 2, 1]);
    expect(all[0]?.reasons.map((r) => r.code)).toContain('structuring');
    expect(all[0]?.features['kycLevel']).toBe('basic');
  });
  it('sees who else pays the recipient: many senders in a day is a fan-in', async () => {
    for (const name of ['c1', 'c2', 'c3', 'c4']) {
      store.seed(wallet(`w-${name}`, name), 100_000n, new Date(0));
      time.now += 60_000;
      await pay(500n, wallet(`w-${name}`, name), bob);
    }
    time.now += 60_000;

    const { transfer } = await pay(500n);

    const [stored] = await risk.find({ transferId: transfer.id, limit: 5 });
    expect(stored?.features['sendersLastDay']).toBe(5);
    expect(stored?.reasons.map((r) => r.code)).toEqual(['fan_in']);
  });
  describe("the recipient's last day", () => {
    const erin = wallet('w-erin', 'erin');
    // Bob is paid by three people and sends it on; then alice pays him.
    const relayThenPay = async (): Promise<Record<string, unknown> | undefined> => {
      store.seed(erin, 0n, new Date(0));
      for (const name of ['c1', 'c2', 'c3']) {
        store.seed(wallet(`w-${name}`, name), 100_000n, new Date(0));
        time.now += 60_000;
        await pay(20_000n, wallet(`w-${name}`, name), bob);
      }
      time.now += 60_000;
      await pay(54_000n, bob, erin);
      time.now += 60_000;
      const { transfer } = await pay(500n);
      const [stored] = await risk.find({ transferId: transfer.id, limit: 5 });
      return stored?.features;
    };

    it('is read in full across pages, however small the page', async () => {
      build({ recipientPaging: { page: 2, maxPages: 10 } });

      expect(await relayThenPay()).toMatchObject({
        payeeInflowLastDayMinor: '60000',
        payeeRelayedLastDayMinor: '54000',
        payeePassThroughPercent: 90,
        payeeHistoryComplete: true,
      });
    });
    it('is left unsaid when the pages run out before the day does', async () => {
      build({ recipientPaging: { page: 2, maxPages: 2 } });

      expect(await relayThenPay()).toMatchObject({
        payeeInflowLastDayMinor: '0',
        payeeRelayedLastDayMinor: '0',
        payeePassThroughPercent: 0,
        payeeHistoryComplete: false,
      });
    });
    it('is complete when the pages end exactly as the history does', async () => {
      build({ recipientPaging: { page: 5, maxPages: 2 } });
      // three payments in, one out and the payment itself: exactly one full page, then an empty one
      expect(await relayThenPay()).toMatchObject({ payeeHistoryComplete: true });
    });
    it('is complete when the last page it may read is not full', async () => {
      build({ recipientPaging: { page: 6, maxPages: 1 } });
      // five records, one page of six

      expect(await relayThenPay()).toMatchObject({ payeeHistoryComplete: true });
    });
    it('stops reading once a page reaches back past the day', async () => {
      build({ recipientPaging: { page: 2, maxPages: 2 } });
      store.seed(wallet('w-old', 'old'), 100_000n, new Date(0));
      await pay(500n, wallet('w-old', 'old'), bob);
      time.now += 60_000;
      await pay(500n, wallet('w-old', 'old'), bob);
      time.now += 25 * 3_600_000;
      await pay(500n);
      time.now += 60_000;

      const { transfer } = await pay(500n);

      const [stored] = await risk.find({ transferId: transfer.id, limit: 5 });
      expect(stored?.features['payeeHistoryComplete']).toBe(true);
    });
  });
  it('leaves top-ups alone: only a user paying from their own wallet is assessed', async () => {
    await transfers.execute({
      ownerId: PSP_OWNER,
      idempotencyKey: 'evt-1',
      fromAccountId: psp.id,
      toAccountId: alice.id,
      amount: money(5_000n, 'EUR'),
      toMustBeWallet: true,
    });

    expect(await risk.find({ limit: 5 })).toEqual([]);
    expect(outcomes).toEqual([{ outcome: 'skipped' }]);
  });
  it('leaves refunds and other corrections alone', async () => {
    const refund: TransferRecord = {
      id: 'r1',
      ownerId: 'bob',
      kind: 'refund',
      relatedTransferId: 'x',
      fromAccountId: bob.id,
      toAccountId: alice.id,
      amount: money(100n, 'EUR'),
      status: 'completed',
      createdAt: new Date(time.now),
    };

    expect(await monitor.assess(refund)).toBeUndefined();
  });
  it('runs several rule sets side by side on the same payment, the first one reported', async () => {
    build({ versions: ['2026-12-v1', '2026-12-v2'] });
    store.seed(wallet('w-fresh', 'fresh'), 0n, new Date(time.now - 3_600_000));

    const { transfer } = await pay(1_000n, alice, wallet('w-fresh', 'fresh'));

    const found = await risk.find({ transferId: transfer.id, limit: 5 });
    expect(found.map((a) => [a.rulesVersion, a.score]).sort()).toEqual([
      ['2026-12-v1', 0],
      ['2026-12-v2', 15],
    ]);
    expect(new Set(found.map((a) => JSON.stringify(a.features))).size).toBe(1);
    expect(outcomes).toEqual([{ outcome: 'low' }]);
  });
  it('reports the bucket of the first rule set listed', async () => {
    const fresh = wallet('w-fresh', 'fresh');
    store.seed(fresh, 0n, new Date(time.now - 3_600_000));
    for (let i = 0; i < 5; i += 1) {
      time.now += 60_000;
      await pay(100n); // alice's usual payment is small
    }
    time.now += 60_000;

    build({ versions: ['2026-12-v1', '2026-12-v2'] });
    await pay(5_000n, alice, fresh); // 50 times the usual, six payments within the hour
    const v1First = outcomes.map((o) => o.outcome);
    build({ versions: ['2026-12-v2', '2026-12-v1'] });
    time.now += 60_000;
    await pay(5_000n, alice, fresh);
    const v2First = outcomes.map((o) => o.outcome);

    expect(v1First).toEqual(['medium']); // v1 sees no problem with the fresh recipient wallet
    expect(v2First).toEqual(['high']);
  });
  it('fails, and says so, for a payment whose recipient does not exist', async () => {
    const ghost: TransferRecord = {
      id: 'g1',
      ownerId: 'alice',
      fromAccountId: alice.id,
      toAccountId: 'w-ghost',
      amount: money(100n, 'EUR'),
      status: 'completed',
      createdAt: new Date(time.now),
    };

    await expect(monitor.assess(ghost)).rejects.toThrow('recipient w-ghost not found');
    await monitor.observe(ghost);
    expect(outcomes.map((o) => o.outcome)).toEqual(['failed']);
  });
  it('filters by rules version', async () => {
    build({ versions: ['2026-12-v1', '2026-12-v2'] });
    await pay(1_000n);

    expect(
      (await risk.find({ rulesVersion: '2026-12-v1', limit: 5 })).map((a) => a.rulesVersion),
    ).toEqual(['2026-12-v1']);
  });
  it('assesses a payment only once per rules version', async () => {
    const { transfer } = await pay(150_000n);

    await monitor.observe(transfer);

    expect(await risk.find({ transferId: transfer.id, limit: 5 })).toHaveLength(1);
  });
  it('never fails the payment when it cannot store an assessment, and says so', async () => {
    build({ failStore: true });

    const { transfer, replayed } = await pay(1_000n);

    expect(replayed).toBe(false);
    expect(store.transferRecord(transfer.id)?.status).toBe('completed');
    expect(store.balance(bob.id)).toBe(1_000n);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.outcome).toBe('failed');
    expect((outcomes[0]?.error as Error).message).toBe('disk full');
  });
  it('does not assess a payment that is replayed, only the one that happened', async () => {
    const command = {
      ownerId: 'alice',
      idempotencyKey: 'same',
      fromAccountId: alice.id,
      toAccountId: bob.id,
      amount: money(1_000n, 'EUR'),
    };
    await transfers.execute(command);
    await transfers.execute(command);

    expect(outcomes).toHaveLength(1);
    expect(store.transferCount()).toBe(1);
  });
});

describe('RiskMonitor review queue', () => {
  it('queues a payment whose bucket reaches the setting, with what raised it', async () => {
    build({ reviewFrom: 'medium' });
    const { transfer } = await pay(150_000n);

    expect(await cases.list('open', 10)).toEqual([
      {
        id: transfer.id,
        userId: 'alice',
        score: 30,
        bucket: 'medium',
        rulesVersion: PRIMARY_RULES_VERSION,
        status: 'open',
        openedAt: new Date(time.now),
      },
    ]);
    expect(opened).toBe(1);
  });
  it('does not queue a payment below the setting', async () => {
    build({ reviewFrom: 'high' });
    await pay(150_000n);
    await pay(1_000n);

    expect(await cases.list(undefined, 10)).toEqual([]);
    expect(opened).toBe(0);
  });
  it('queues nothing when no setting is given', async () => {
    build();
    await pay(150_000n);

    expect(await cases.list(undefined, 10)).toEqual([]);
  });
  it('queues a harmless payment on neither setting', async () => {
    build({ reviewFrom: 'medium' });
    await pay(1_000n);

    expect(await cases.list(undefined, 10)).toEqual([]);
  });
  it('opens one case per payment and counts it once, however often it is observed', async () => {
    build({ reviewFrom: 'medium' });
    const { transfer } = await pay(150_000n);

    await monitor.observe(transfer);

    expect(await cases.list(undefined, 10)).toHaveLength(1);
    expect(opened).toBe(1);
  });
  it('decides by the first rule set listed', async () => {
    build({ reviewFrom: 'medium', versions: ['2026-12-v1', '2026-12-v2'] });
    await pay(150_000n);

    expect((await cases.list(undefined, 10))[0]?.rulesVersion).toBe('2026-12-v1');
  });
});

describe('TransferService observer', () => {
  it('drops whatever the observer throws: the payment stands', async () => {
    const service = new TransferService({
      uow: store.uow,
      clock,
      newId: () => 'only',
      onCompleted: () => Promise.reject(new Error('observer bug')),
    });

    const result = await service.execute({
      ownerId: 'alice',
      idempotencyKey: 'k',
      fromAccountId: alice.id,
      toAccountId: bob.id,
      amount: money(100n, 'EUR'),
    });

    expect(result.transfer.id).toBe('only');
    expect(store.balance(bob.id)).toBe(100n);
  });
  it('is not told about a payment that failed', async () => {
    let told = 0;
    const service = new TransferService({
      uow: store.uow,
      clock,
      newId: () => 'x',
      onCompleted: () => {
        told += 1;
        return Promise.resolve();
      },
    });

    await expect(
      service.execute({
        ownerId: 'alice',
        idempotencyKey: 'k',
        fromAccountId: alice.id,
        toAccountId: bob.id,
        amount: money(999_999_999n, 'EUR'),
      }),
    ).rejects.toThrow();

    expect(told).toBe(0);
  });
});
