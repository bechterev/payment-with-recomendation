import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ObservabilityModule } from '../../../shared/observability/observability.module.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let lines: string[];
const http = (): request.Agent => request(app.getHttpServer() as Server);

beforeEach(async () => {
  lines = [];
  const store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    10n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  const ref = await Test.createTestingModule({
    imports: [
      TransfersModule,
      persistence(store),
      ObservabilityModule.forRoot({ sink: (l) => lines.push(l) }),
    ],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('expected domain errors are visible in metrics and in the log', () => {
  it('counts them by stable code, and puts the code in the request log line', async () => {
    const transfer = (cents: string): request.Test =>
      http()
        .post('/transfers')
        .set('x-user-id', 'alice')
        .set('idempotency-key', `k-${cents}`)
        .send({
          fromAccountId: 'wa',
          toAccountNumber: '999999999951',
          amount: { value: cents, currency: 'EUR' },
        });

    await transfer('50');
    await transfer('60');
    await http().get('/accounts/nope').set('x-user-id', 'alice');
    for (let i = 0; i < 50 && lines.length < 3; i += 1) await new Promise((r) => setTimeout(r, 5));

    const metrics = await http().get('/metrics').set('x-user-id', 'ops').set('x-roles', 'operator');

    expect(metrics.text).toContain('domain_errors_total{code="insufficient_funds"} 2');
    expect(metrics.text).toContain('domain_errors_total{code="account_not_found"} 1');
    expect(lines.map((l) => JSON.parse(l) as { code?: string }).map((l) => l.code)).toEqual([
      'insufficient_funds',
      'insufficient_funds',
      'account_not_found',
    ]);
  });
});
