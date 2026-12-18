import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../../shared/money.js';
import { createMongoClient } from '../../mongo/client.js';
import { collectionsOf, type Collections } from '../../mongo/collections.js';
import { ensureIndexes } from '../../mongo/indexes.js';
import { MongoUnitOfWork } from '../../mongo/unit-of-work.js';
import { TransferService } from '../../transfer-service.js';
import { pspAccountId, PSP_OWNER } from '../../topup-service.js';
import { MongoTransferHistoryRepository } from '../../mongo/history-repository.js';
import { MongoAccountRepository } from '../../mongo/account-repository.js';
import { RiskMonitor } from '../monitor.js';
import { DEFAULT_RISK_PARAMS } from '../params.js';
import type { RiskAssessment, RiskCase, RiskCaseDecision } from '../types.js';
import { MongoRiskAssessmentStore, MongoRiskCaseStore } from './risk-store.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

const T = Date.parse('2026-01-01T12:00:00.000Z');
let client: MongoClient;
let db: Db;
let c: Collections;
let store: MongoRiskAssessmentStore;

const assessment = (transferId: string, over: Partial<RiskAssessment> = {}): RiskAssessment => ({
  transferId,
  userId: 'alice',
  currency: 'EUR',
  score: 30,
  bucket: 'medium',
  reasons: [
    {
      code: 'new_payee_large',
      weight: 30,
      evidence: { amountMinor: '150000', thresholdMinor: '100000' },
    },
  ],
  features: { amountMinor: '150000', newPayee: true, walletAgeHours: 5 },
  rulesVersion: 'v1',
  paramsHash: 'abc',
  computedAt: new Date(T),
  ...over,
});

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
  store = new MongoRiskAssessmentStore(db);
});

describe('risk assessments on MongoDB', () => {
  it('stores an assessment with its reasons and features, and reads it back as it was', async () => {
    const a = assessment('t1');

    await store.save(a);

    expect(await store.find({ transferId: 't1', limit: 5 })).toEqual([a]);
  });
  it('keeps the first assessment of a payment and rules version, also when two are saved at once', async () => {
    await Promise.all([
      store.save(assessment('t1', { score: 30 })),
      store.save(assessment('t1', { score: 90, bucket: 'high' })),
      store.save(assessment('t1', { score: 50, bucket: 'medium' })),
    ]);

    const found = await store.find({ transferId: 't1', limit: 5 });

    expect(found).toHaveLength(1);
    expect(await c.riskAssessments.countDocuments({ transferId: 't1' })).toBe(1);
  });
  it('keeps one assessment per rules version side by side', async () => {
    await store.save(assessment('t1', { rulesVersion: 'v1' }));
    await store.save(assessment('t1', { rulesVersion: 'v2', score: 70, bucket: 'high' }));

    const found = await store.find({ transferId: 't1', limit: 5 });

    expect(found.map((a) => a.rulesVersion).sort()).toEqual(['v1', 'v2']);
    expect((await store.find({ rulesVersion: 'v2', limit: 5 })).map((a) => a.score)).toEqual([70]);
  });
  it('finds by user and bucket, newest first, within the limit', async () => {
    await store.save(assessment('t1', { computedAt: new Date(T) }));
    await store.save(assessment('t2', { computedAt: new Date(T + 1000), bucket: 'low', score: 0 }));
    await store.save(assessment('t3', { computedAt: new Date(T + 2000) }));
    await store.save(assessment('t4', { computedAt: new Date(T + 3000), userId: 'bob' }));

    expect((await store.find({ userId: 'alice', limit: 10 })).map((a) => a.transferId)).toEqual([
      't3',
      't2',
      't1',
    ]);
    expect(
      (await store.find({ userId: 'alice', bucket: 'medium', limit: 10 })).map((a) => a.transferId),
    ).toEqual(['t3', 't1']);
    expect((await store.find({ limit: 2 })).map((a) => a.transferId)).toEqual(['t4', 't3']);
    expect(await store.find({ userId: 'nobody', limit: 10 })).toEqual([]);
  });
  it('assesses real payments from the database history, in the shadow', async () => {
    const created = new Date(T - 30 * 24 * 3_600_000);
    await c.accounts.insertMany([
      {
        _id: 'w-alice',
        ownerId: 'alice',
        kind: 'wallet',
        currency: 'EUR',
        balance: 10_000_000n,
        createdAt: created,
      },
      {
        _id: 'w-bob',
        ownerId: 'bob',
        kind: 'wallet',
        currency: 'EUR',
        balance: 0n,
        createdAt: created,
      },
      {
        _id: pspAccountId('EUR'),
        ownerId: PSP_OWNER,
        kind: 'external',
        currency: 'EUR',
        balance: 0n,
        createdAt: created,
      },
    ]);
    const deps = {
      uow: new MongoUnitOfWork(client, db),
      clock: { now: () => new Date(T) },
      newId: () => randomUUID(),
    };
    const monitor = new RiskMonitor({
      accounts: new MongoAccountRepository(db),
      history: new MongoTransferHistoryRepository(db),
      uow: deps.uow,
      store,
      clock: deps.clock,
      params: DEFAULT_RISK_PARAMS,
    });
    const transfers = new TransferService({ ...deps, onCompleted: (t) => monitor.observe(t) });

    const { transfer } = await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: 'k1',
      fromAccountId: 'w-alice',
      toAccountId: 'w-bob',
      amount: money(150_000n, 'EUR'),
    });

    const [found] = await store.find({ transferId: transfer.id, limit: 5 });
    expect(found).toMatchObject({ userId: 'alice', score: 30, bucket: 'medium' });
    expect(found?.reasons.map((r) => r.code)).toEqual(['new_payee_large']);
    expect(found?.features).toMatchObject({ newPayee: true, amountMinor: '150000' });
  });
});

describe('risk review cases on MongoDB', () => {
  const open = (id: string, minutes = 0): RiskCase => ({
    id,
    userId: 'alice',
    score: 70,
    bucket: 'high',
    rulesVersion: '2026-12-v2',
    status: 'open',
    openedAt: new Date(T + minutes * 60_000),
  });
  const decision = (
    by: string,
    status: RiskCaseDecision['status'] = 'confirmed',
  ): RiskCaseDecision => ({
    status,
    decidedBy: by,
    decidedAt: new Date(T + 3_600_000),
    note: `by ${by}`,
  });

  it('stores a case and reads it back as it was', async () => {
    const cases = new MongoRiskCaseStore(db);

    expect(await cases.open(open('t1'))).toBe(true);

    expect(await cases.get('t1')).toEqual(open('t1'));
    expect(await cases.get('nope')).toBeUndefined();
  });
  it('keeps one case per payment, also when it is opened twice at once', async () => {
    const cases = new MongoRiskCaseStore(db);

    const results = await Promise.all([
      cases.open({ ...open('t1'), score: 60 }),
      cases.open({ ...open('t1'), score: 90 }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await cases.list(undefined, 10)).toHaveLength(1);
  });
  it('lists the oldest first, by status, within the limit', async () => {
    const cases = new MongoRiskCaseStore(db);
    await cases.open(open('late', 10));
    await cases.open(open('early', 1));
    await cases.open(open('middle', 5));
    await cases.decide('middle', decision('ops'));

    expect((await cases.list('open', 10)).map((x) => x.id)).toEqual(['early', 'late']);
    expect((await cases.list(undefined, 2)).map((x) => x.id)).toEqual(['early', 'middle']);
    expect((await cases.list('confirmed', 10)).map((x) => x.id)).toEqual(['middle']);
  });
  it('decides a case once: of two simultaneous decisions one wins and the record keeps it', async () => {
    const cases = new MongoRiskCaseStore(db);
    await cases.open(open('t1'));

    const results = await Promise.all([
      cases.decide('t1', decision('a', 'confirmed')),
      cases.decide('t1', decision('b', 'dismissed')),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    const stored = await cases.get('t1');
    expect(stored?.decidedBy).toBe(stored?.status === 'confirmed' ? 'a' : 'b');
    expect(await cases.decide('t1', decision('c'))).toBe(false);
    expect(await cases.decide('missing', decision('c'))).toBe(false);
  });
});
