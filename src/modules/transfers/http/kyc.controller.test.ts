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
const ask = (userId: string, level: string, operatorId = 'ops-1'): request.Test =>
  operator(http().post('/operator/kyc-requests'), operatorId).send({ userId, level });
const approve = (id: string, operatorId = 'ops-2'): request.Test =>
  operator(http().post(`/operator/kyc-requests/${id}/approve`), operatorId);
/** Raises a level the way it must be done: one operator asks, another approves. */
const raise = async (userId: string, level: string): Promise<void> => {
  const asked = await ask(userId, level).expect(201);
  await approve((asked.body as { id: string }).id).expect(200);
};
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
    await raise('alice', 'basic');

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
    await raise('alice', 'basic');

    const res = await http().get('/kyc').set('x-user-id', 'alice').expect(200);

    expect(res.body).toEqual({
      userId: 'alice',
      level: 'basic',
      limits: { perTransfer: '500', dailySend: '800' },
    });
  });
  it('shows null for a limit that does not exist, and "none" to a user nobody verified', async () => {
    await raise('bob', 'full');

    expect((await http().get('/kyc').set('x-user-id', 'bob')).body).toMatchObject({
      level: 'full',
      limits: { perTransfer: null, dailySend: null },
    });
    expect((await http().get('/kyc').set('x-user-id', 'carol')).body).toMatchObject({
      level: 'none',
    });
  });
  it('lets an operator read anyone, and nobody else', async () => {
    await raise('alice', 'basic');

    const res = await operator(http().get('/operator/users/alice/kyc')).expect(200);
    expect(res.body).toMatchObject({ userId: 'alice', level: 'basic' });
    await http().get('/operator/users/alice/kyc').set('x-user-id', 'bob').expect(403);
    await http().get('/operator/users/alice/kyc').expect(401);
  });
});

describe('setting a level', () => {
  it('refuses to raise a level directly: 422 kyc_approval_required', async () => {
    const res = await setLevel('alice', 'full');

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'kyc_approval_required' });
    expect((await http().get('/kyc').set('x-user-id', 'alice')).body).toMatchObject({
      level: 'none',
    });
  });
  it('returns the new level and records who set it', async () => {
    await raise('alice', 'full');

    const res = await operator(http().put('/operator/users/alice/kyc'), 'ops-3')
      .send({ level: 'basic' })
      .expect(200);

    expect(res.body).toMatchObject({ userId: 'alice', level: 'basic', setBy: 'ops-3' });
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
    for (let i = 0; i < 30; i += 1) await setLevel('alice', 'none').expect(200);

    await setLevel('alice', 'none').expect(429);
  });
});

describe('raising a level with a second operator', () => {
  it('changes nothing until a different operator approves', async () => {
    const asked = await ask('alice', 'basic').expect(201);

    expect(asked.body).toMatchObject({
      userId: 'alice',
      level: 'basic',
      status: 'pending',
      requestedBy: 'ops-1',
    });
    expect((await http().get('/kyc').set('x-user-id', 'alice')).body).toMatchObject({
      level: 'none',
    });
    await pay('100', 'k1').expect(422);

    const done = await approve((asked.body as { id: string }).id).expect(200);

    expect(done.body).toMatchObject({
      request: { status: 'approved', decidedBy: 'ops-2' },
      kyc: { userId: 'alice', level: 'basic' },
    });
    await pay('100', 'k2').expect(201);
  });
  it('refuses the operator who asked: 403 same_operator, and the request stays pending', async () => {
    const asked = await ask('alice', 'basic').expect(201);
    const id = (asked.body as { id: string }).id;

    const res = await approve(id, 'ops-1');

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'same_operator' });
    const list = await operator(http().get('/operator/kyc-requests?status=pending')).expect(200);
    expect((list.body as { items: { id: string }[] }).items.map((r) => r.id)).toEqual([id]);
  });
  it('answers 409 to a second pending request and to a decision on a decided one', async () => {
    const asked = await ask('alice', 'basic').expect(201);
    const id = (asked.body as { id: string }).id;

    expect((await ask('alice', 'full', 'ops-3')).status).toBe(409);
    await approve(id).expect(200);
    const again = await approve(id, 'ops-3');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'kyc_request_decided' });
  });
  it('answers 422 for a level that is not higher, and 404 for an unknown request', async () => {
    await raise('alice', 'basic');

    const same = await ask('alice', 'basic');
    expect(same.status).toBe(422);
    expect(same.body).toMatchObject({ code: 'kyc_not_an_upgrade' });
    const missing = await approve('nope');
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: 'kyc_request_not_found' });
  });
  it('lets any operator reject, with a note, and a rejected request cannot be approved', async () => {
    const asked = await ask('alice', 'basic').expect(201);
    const id = (asked.body as { id: string }).id;

    const res = await operator(http().post(`/operator/kyc-requests/${id}/reject`))
      .send({ note: 'documents unclear' })
      .expect(200);

    expect(res.body).toMatchObject({ status: 'rejected', note: 'documents unclear' });
    expect((await approve(id)).status).toBe(409);
  });
  it.each([
    ['an unknown level', { userId: 'alice', level: 'vip' }],
    ['"none" as the level asked for', { userId: 'alice', level: 'none' }],
    ['an extra field', { userId: 'alice', level: 'basic', note: 'x' }],
    ['a provider account as the user', { userId: 'system:psp', level: 'basic' }],
    ['an id with a space', { userId: 'a b', level: 'basic' }],
  ])('refuses %s with 400', async (_name, body) => {
    await operator(http().post('/operator/kyc-requests')).send(body).expect(400);
  });
  it('is closed to ordinary users and to nobody, on every route', async () => {
    const asked = await ask('alice', 'basic').expect(201);
    const id = (asked.body as { id: string }).id;
    const routes = [
      http().post('/operator/kyc-requests').send({ userId: 'alice', level: 'full' }),
      http().get('/operator/kyc-requests'),
      http().post(`/operator/kyc-requests/${id}/approve`),
      http().post(`/operator/kyc-requests/${id}/reject`).send({}),
    ];

    for (const route of routes) {
      await route.set('x-user-id', 'alice').expect(403);
    }
    await http().post(`/operator/kyc-requests/${id}/approve`).expect(401);
    expect((await http().get('/kyc').set('x-user-id', 'alice')).body).toMatchObject({
      level: 'none',
    });
  });
});
