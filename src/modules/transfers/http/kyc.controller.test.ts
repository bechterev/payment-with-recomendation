import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KycPolicy } from '../ports.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

const policy: KycPolicy = {
  none: { perTransferMinor: 0n, dailySendMinor: 0n },
  basic: { perTransferMinor: 500n, dailySendMinor: 800n },
  full: {},
};

let app: INestApplication;
let store: InMemoryStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const operator = (t: request.Test, id = 'ops-1'): request.Test =>
  t.set('x-user-id', id).set('x-roles', 'operator');
const setLevel = (userId: string, level: string): request.Test =>
  operator(http().put(`/operator/users/${userId}/kyc`)).send({ level });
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

const start = async (kycPolicy?: KycPolicy): Promise<void> => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    10_000n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  const ref = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store, kycPolicy === undefined ? {} : { kycPolicy })],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
};

beforeEach(async () => {
  await start(policy);
});
afterEach(async () => {
  await app.close();
});

describe('payments under KYC limits', () => {
  it('refuses an unverified user with 422 kyc_limit_exceeded, and moves nothing', async () => {
    const res = await pay('100', 'k1');

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'kyc_limit_exceeded' });
    expect(store.balance('wa')).toBe(10_000n);
  });
  it('lets the same user pay once an operator raised the level, within its limits', async () => {
    await setLevel('alice', 'basic').expect(200);

    await pay('500', 'k1').expect(201);
    await pay('501', 'k2').expect(422);
    await pay('300', 'k3').expect(201);
    const over = await pay('1', 'k4');

    expect(over.status).toBe(422);
    expect((over.body as { message: string }).message).toMatch(/per day/);
  });
  it('limits nobody when no policy is configured', async () => {
    await app.close();
    await start(undefined);

    await pay('9000', 'k1').expect(201);
  });
});

describe('reading a level', () => {
  it('shows a user their own level and limits, so a refusal can be explained', async () => {
    await setLevel('alice', 'basic').expect(200);

    const res = await http().get('/kyc').set('x-user-id', 'alice').expect(200);

    expect(res.body).toEqual({
      userId: 'alice',
      level: 'basic',
      limits: { perTransfer: '500', dailySend: '800' },
    });
  });
  it('shows null for a limit that does not exist, and "none" to a user nobody verified', async () => {
    await setLevel('bob', 'full').expect(200);

    expect((await http().get('/kyc').set('x-user-id', 'bob')).body).toMatchObject({
      level: 'full',
      limits: { perTransfer: null, dailySend: null },
    });
    expect((await http().get('/kyc').set('x-user-id', 'carol')).body).toMatchObject({
      level: 'none',
    });
  });
  it('lets an operator read anyone, and nobody else', async () => {
    await setLevel('alice', 'basic').expect(200);

    const res = await operator(http().get('/operator/users/alice/kyc')).expect(200);
    expect(res.body).toMatchObject({ userId: 'alice', level: 'basic' });
    await http().get('/operator/users/alice/kyc').set('x-user-id', 'bob').expect(403);
    await http().get('/operator/users/alice/kyc').expect(401);
  });
});

describe('setting a level', () => {
  it('returns the new level and records who set it', async () => {
    const res = await setLevel('alice', 'full').expect(200);

    expect(res.body).toMatchObject({ userId: 'alice', level: 'full', setBy: 'ops-1' });
    expect(typeof (res.body as { setAt: unknown }).setAt).toBe('string');
  });
  it('is closed to ordinary users and to nobody: a user must not verify themselves', async () => {
    await http()
      .put('/operator/users/alice/kyc')
      .set('x-user-id', 'alice')
      .send({ level: 'full' })
      .expect(403);
    await http().put('/operator/users/alice/kyc').send({ level: 'full' }).expect(401);

    expect((await http().get('/kyc').set('x-user-id', 'alice')).body).toMatchObject({
      level: 'none',
    });
  });
  it.each([
    ['an unknown level', { level: 'vip' }],
    ['no level', {}],
    ['an extra field', { level: 'basic', limit: '1' }],
  ])('refuses %s with 400', async (_name, body) => {
    await operator(http().put('/operator/users/alice/kyc')).send(body).expect(400);
  });
  it('refuses an id that is not a user id, including a provider account', async () => {
    await setLevel('system:psp', 'full').expect(400);
    await setLevel('a%20b', 'full').expect(400);
  });
  it('is limited per operator', async () => {
    for (let i = 0; i < 30; i += 1) await setLevel('alice', 'basic').expect(200);

    await setLevel('alice', 'basic').expect(429);
  });
});
