import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MetricsRegistry } from '../../../shared/observability/registry.js';
import { InMemoryRiskStore } from '../risk/memory-store.js';
import { RiskModule } from '../risk/risk.module.js';
import { DEFAULT_RISK_PARAMS } from '../risk/params.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let store: InMemoryStore;
let risk: InMemoryRiskStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const operator = (t: request.Test): request.Test =>
  t.set('x-user-id', 'ops-1').set('x-roles', 'operator');
const pay = (cents: string, key: string): request.Test =>
  http()
    .post('/transfers')
    .set('x-user-id', 'alice')
    .set('idempotency-key', key)
    .send({
      fromAccountId: 'wa',
      toAccountNumber: '999999999951',
      amount: { value: cents, currency: 'EUR' },
    });

const start = async (shadow: boolean): Promise<void> => {
  store = new InMemoryStore();
  risk = new InMemoryRiskStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    10_000_000n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  const ref = await Test.createTestingModule({
    imports: [
      TransfersModule,
      persistence(store, { riskStore: risk }),
      ...(shadow ? [RiskModule.forRoot(DEFAULT_RISK_PARAMS)] : []),
    ],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
};
afterEach(async () => {
  await app.close();
});

describe('risk assessments over HTTP', () => {
  describe('in shadow mode', () => {
    beforeEach(() => start(true));

    it('assesses a payment and shows the operator why, without changing the answer to the payer', async () => {
      const paid = await pay('150000', 'k1');

      expect(paid.status).toBe(201);
      expect(Object.keys(paid.body as object)).not.toContain('risk');
      const res = await operator(http().get('/operator/risk-assessments'));

      expect(res.status).toBe(200);
      const items = (res.body as { items: Record<string, unknown>[] }).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        userId: 'alice',
        currency: 'EUR',
        score: 30,
        bucket: 'medium',
        rulesVersion: expect.stringMatching(/^\d{4}-\d{2}-v\d+$/) as string,
        reasons: [
          {
            code: 'new_payee_large',
            weight: 30,
            evidence: { amountMinor: '150000', thresholdMinor: '100000' },
          },
        ],
        features: { amountMinor: '150000', newPayee: true },
      });
      expect(typeof items[0]?.['computedAt']).toBe('string');
    });
    it('filters by payment, user and bucket, and limits the answer', async () => {
      const first = (await pay('150000', 'k1')).body as { id: string };
      await pay('100', 'k2');

      const byTransfer = await operator(
        http().get(`/operator/risk-assessments?transferId=${first.id}`),
      );
      const byBucket = await operator(http().get('/operator/risk-assessments?bucket=low'));
      const byUser = await operator(http().get('/operator/risk-assessments?userId=nobody'));
      const limited = await operator(http().get('/operator/risk-assessments?limit=1'));

      expect((byTransfer.body as { items: unknown[] }).items).toHaveLength(1);
      expect((byBucket.body as { items: { bucket: string }[] }).items.map((i) => i.bucket)).toEqual(
        ['low'],
      );
      expect((byUser.body as { items: unknown[] }).items).toEqual([]);
      expect((limited.body as { items: unknown[] }).items).toHaveLength(1);
    });
    it('filters by rules version', async () => {
      await pay('150000', 'k1');

      const latest = await operator(
        http().get('/operator/risk-assessments?rulesVersion=2026-12-v3'),
      );
      const older = await operator(
        http().get('/operator/risk-assessments?rulesVersion=2026-12-v1'),
      );

      expect((latest.body as { items: unknown[] }).items).toHaveLength(1);
      expect((older.body as { items: unknown[] }).items).toEqual([]);
    });
    it('refuses a bad query', async () => {
      for (const q of [
        'bucket=huge',
        'rulesVersion=2020-01-v1',
        'limit=0',
        'limit=101',
        'limit=x',
        'other=1',
      ]) {
        expect((await operator(http().get(`/operator/risk-assessments?${q}`))).status).toBe(400);
      }
    });
    it('is for operators only', async () => {
      expect(
        (await http().get('/operator/risk-assessments').set('x-user-id', 'alice')).status,
      ).toBe(403);
      expect((await http().get('/operator/risk-assessments')).status).toBe(401);
    });
    it('counts what it looked at', async () => {
      await pay('150000', 'k1');
      await pay('100', 'k2');

      const metrics = app.get(MetricsRegistry).render();

      expect(metrics).toContain('risk_assessments_total{outcome="medium"} 1');
      expect(metrics).toContain('risk_assessments_total{outcome="low"} 1');
    });
  });

  it('stores nothing when risk assessment is not switched on', async () => {
    await start(false);

    expect((await pay('150000', 'k1')).status).toBe(201);

    expect(await risk.find({ limit: 10 })).toEqual([]);
  });
});
