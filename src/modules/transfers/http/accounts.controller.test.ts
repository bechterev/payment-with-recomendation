import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAccountNumber } from '../account-number.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let store: InMemoryStore;

const http = (): request.Agent => request(app.getHttpServer() as Server); // getHttpServer() is typed any
const as = (user: string | null, req: request.Test): request.Test =>
  user === null ? req : req.set('x-user-id', user);
const open = (user: string | null, body: unknown = { currency: 'EUR' }): request.Test =>
  as(user, http().post('/accounts')).send(body as object);

beforeEach(async () => {
  store = new InMemoryStore();
  const moduleRef = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store)],
  }).compile();
  app = moduleRef.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('POST /accounts', () => {
  it('shows the public account number in groups of four, never the owner', async () => {
    const res = await open('alice');

    const body = res.body as { number: string; ownerId?: string };
    expect(body.number).toMatch(/^[1-9]\d{3} \d{4} \d{4}$/);
    expect(parseAccountNumber(body.number)).toBeDefined();
    expect(body).not.toHaveProperty('ownerId');
  });
  it('opens a wallet: 201 with a zero balance as a string', async () => {
    const res = await open('alice');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'wallet',
      currency: 'EUR',
      balance: { value: '0', currency: 'EUR' },
    });
    expect(typeof (res.body as { id: unknown }).id).toBe('string');
    expect(res.body).not.toHaveProperty('ownerId');
  });

  it('is idempotent: opening again returns the same wallet with 200', async () => {
    const first = await open('alice');
    const again = await open('alice');

    expect(again.status).toBe(200);
    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id);
  });

  it('opens a separate wallet for another currency', async () => {
    const eur = await open('alice');
    const usd = await open('alice', { currency: 'USD' });

    expect(usd.status).toBe(201);
    expect((usd.body as { id: string }).id).not.toBe((eur.body as { id: string }).id);
  });

  it('answers 401 without a user', async () => {
    expect((await open(null)).status).toBe(401);
  });

  it.each([
    ['unknown currency', { currency: 'XXX' }],
    ['missing currency', {}],
    ['currency is not a string', { currency: 1 }],
    ['unexpected field', { currency: 'EUR', ownerId: 'mallory' }],
    ['unexpected balance', { currency: 'EUR', balance: '1000000' }],
  ])('answers 400 for %s', async (_name, body) => {
    const res = await open('alice', body);

    expect(res.status).toBe(400);
    expect(await store.accounts.listByOwner('alice')).toHaveLength(0);
  });
});

describe('GET /accounts and /accounts/:id', () => {
  it('lists only the caller’s accounts', async () => {
    await open('alice');
    await open('alice', { currency: 'USD' });
    await open('bob');

    const res = await as('alice', http().get('/accounts'));

    expect(res.status).toBe(200);
    // Both wallets can share one millisecond, so the order is not asserted here (the service test covers it).
    expect((res.body as { currency: string }[]).map((a) => a.currency).sort()).toEqual([
      'EUR',
      'USD',
    ]);
  });

  it('returns an own account with its balance', async () => {
    const created = (await open('alice')).body as { id: string };
    store.seed({ id: created.id, ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 1234n);

    const res = await as('alice', http().get(`/accounts/${created.id}`));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: created.id, balance: { value: '1234', currency: 'EUR' } });
  });

  it('answers 404 for another user’s account and for an unknown id alike', async () => {
    const created = (await open('alice')).body as { id: string };

    const foreign = await as('mallory', http().get(`/accounts/${created.id}`));
    const unknown = await as('mallory', http().get('/accounts/nope'));

    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(foreign.body).toEqual({
      ...(unknown.body as object),
      message: (foreign.body as { message: string }).message,
    });
    expect(foreign.body).toMatchObject({ code: 'account_not_found' });
  });

  it('answers 401 without a user', async () => {
    expect((await as(null, http().get('/accounts'))).status).toBe(401);
    expect((await as(null, http().get('/accounts/x'))).status).toBe(401);
  });

  it('lets a freshly opened wallet receive a transfer', async () => {
    store.seed({ id: 'acc-alice', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 500n);
    const bob = (await open('bob')).body as { id: string; number: string };

    const transfer = await as('alice', http().post('/transfers'))
      .set('idempotency-key', 'k1')
      .send({
        fromAccountId: 'acc-alice',
        toAccountNumber: bob.number,
        amount: { value: '120', currency: 'EUR' },
      });
    const balance = await as('bob', http().get(`/accounts/${bob.id}`));

    expect(transfer.status).toBe(201);
    expect(balance.body).toMatchObject({ balance: { value: '120', currency: 'EUR' } });
  });
});
