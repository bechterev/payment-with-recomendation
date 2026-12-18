import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryRiskCaseStore } from '../risk/memory-store.js';
import { DEFAULT_RISK_PARAMS } from '../risk/params.js';
import { RiskModule } from '../risk/risk.module.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let cases: InMemoryRiskCaseStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const operator = (t: request.Test, id = 'ops-1'): request.Test =>
  t.set('x-user-id', id).set('x-roles', 'operator');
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

beforeEach(async () => {
  const store = new InMemoryStore();
  cases = new InMemoryRiskCaseStore();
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
      persistence(store, { riskCases: cases }),
      RiskModule.forRoot(DEFAULT_RISK_PARAMS, undefined, 'medium'),
    ],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('risk review queue over HTTP', () => {
  it('queues a flagged payment, which an operator can list and decide once', async () => {
    const paid = (await pay('150000', 'k1')).body as { id: string };

    const list = await operator(http().get('/operator/risk-cases'));
    expect(list.status).toBe(200);
    expect((list.body as { items: Record<string, unknown>[] }).items).toMatchObject([
      { id: paid.id, userId: 'alice', bucket: 'medium', status: 'open' },
    ]);

    const decided = await operator(http().post(`/operator/risk-cases/${paid.id}/decide`)).send({
      decision: 'dismissed',
      note: '  the customer is buying a car  ',
    });
    expect(decided.status).toBe(200);
    expect(decided.body).toMatchObject({
      status: 'dismissed',
      decidedBy: 'ops-1',
      note: 'the customer is buying a car',
    });
    expect(typeof (decided.body as { decidedAt: unknown }).decidedAt).toBe('string');

    const again = await operator(
      http().post(`/operator/risk-cases/${paid.id}/decide`),
      'ops-2',
    ).send({
      decision: 'confirmed',
      note: 'second opinion',
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'risk_case_decided' });
    expect((await operator(http().get('/operator/risk-cases'))).body).toEqual({ items: [] });
    const done = await operator(http().get('/operator/risk-cases?status=dismissed'));
    expect((done.body as { items: unknown[] }).items).toHaveLength(1);
  });
  it('does not queue an unremarkable payment', async () => {
    await pay('100', 'k1');

    expect((await operator(http().get('/operator/risk-cases'))).body).toEqual({ items: [] });
  });
  it('answers 404 for a case that does not exist', async () => {
    const res = await operator(http().post('/operator/risk-cases/nope/decide')).send({
      decision: 'confirmed',
      note: 'x',
    });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'risk_case_not_found' });
  });
  it('requires a decision and a note, and nothing else', async () => {
    const post = (body: object): request.Test =>
      operator(http().post('/operator/risk-cases/x/decide')).send(body);

    expect((await post({ decision: 'confirmed' })).status).toBe(400);
    expect((await post({ decision: 'confirmed', note: '   ' })).status).toBe(400);
    expect((await post({ decision: 'confirmed', note: 'a'.repeat(201) })).status).toBe(400);
    expect((await post({ decision: 'maybe', note: 'x' })).status).toBe(400);
    expect((await post({ decision: 'confirmed', note: 'x', extra: 1 })).status).toBe(400);
    expect((await operator(http().get('/operator/risk-cases?status=weird'))).status).toBe(400);
  });
  it('is for operators only', async () => {
    expect((await http().get('/operator/risk-cases')).status).toBe(401);
    const user = await http().get('/operator/risk-cases').set('x-user-id', 'alice');
    expect(user.status).toBe(403);
    const decide = await http()
      .post('/operator/risk-cases/x/decide')
      .set('x-user-id', 'alice')
      .send({ decision: 'confirmed', note: 'x' });
    expect(decide.status).toBe(403);
  });
  it('tells operators how the rules fared in their verdicts', async () => {
    const paid = (await pay('150000', 'k1')).body as { id: string };
    expect((await operator(http().get('/operator/risk-cases/stats'))).body).toEqual({
      decided: 0,
      confirmed: 0,
      dismissed: 0,
      rules: [],
    });
    await operator(http().post(`/operator/risk-cases/${paid.id}/decide`)).send({
      decision: 'confirmed',
      note: 'fraud',
    });

    const res = await operator(http().get('/operator/risk-cases/stats'));

    expect(res.body).toMatchObject({
      decided: 1,
      confirmed: 1,
      rules: [{ code: 'new_payee_large', fired: 1, precisionPct: 100 }],
    });
    expect((await http().get('/operator/risk-cases/stats').set('x-user-id', 'alice')).status).toBe(
      403,
    );
  });
});
