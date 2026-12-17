import type { Server } from 'node:http';
import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signatureHeader } from '../psp-signature.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence, TEST_PSP_SECRET } from '../testing/test-module.js';
import { CLOCK } from '../tokens.js';
import { PSP_OWNER, pspAccountId } from '../topup-service.js';
import { TransfersModule } from '../transfers.module.js';

const HOLD_SECONDS = 3600;
const START = 1_700_000_000;
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest's options type extends a class that only has plain fields
const appOptions: NestApplicationOptions = { rawBody: true };

let app: INestApplication;
let store: InMemoryStore;
let nowSeconds: number;
const http = (): request.Agent => request(app.getHttpServer() as Server);

const topUp = (id: string, cents: string): request.Test => {
  const raw = Buffer.from(
    JSON.stringify({
      id,
      type: 'payment.succeeded',
      walletId: 'wa',
      amount: { value: cents, currency: 'EUR' },
    }),
  );
  return http()
    .post('/webhooks/psp')
    .set('content-type', 'application/json')
    .set('x-psp-signature', signatureHeader(TEST_PSP_SECRET, nowSeconds, raw))
    .send(raw.toString());
};
const pay = (key: string, cents: string): request.Test =>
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
  nowSeconds = START;
  store = new InMemoryStore();
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    0n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  const ref = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store, { fundsHoldMs: HOLD_SECONDS * 1000 })],
  })
    .overrideProvider(CLOCK)
    .useValue({ now: () => new Date(nowSeconds * 1000) })
    .compile();
  app = ref.createNestApplication(appOptions);
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('funds hold through the API', () => {
  it('answers 422 insufficient_funds for money that arrived a moment ago, and says why', async () => {
    await topUp('evt_1', '500');

    const res = await pay('k1', '100');

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'insufficient_funds' });
    expect((res.body as { message: string }).message).toMatch(/on hold/);
    expect(store.balance('wa')).toBe(500n);
  });
  it('is not applied to money the wallet received from other users', async () => {
    store.seed(
      { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
      1000n,
    );
    await http()
      .post('/transfers')
      .set('x-user-id', 'bob')
      .set('idempotency-key', 'bob-pays')
      .send({
        fromAccountId: 'wb',
        toAccountNumber: '100000000093',
        amount: { value: '300', currency: 'EUR' },
      });

    expect((await pay('k1', '300')).status).toBe(201);
  });
});
