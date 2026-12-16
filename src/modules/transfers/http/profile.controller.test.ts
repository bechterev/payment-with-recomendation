import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let store: InMemoryStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const as = (user: string | null, req: request.Test): request.Test =>
  user === null ? req : req.set('x-user-id', user);

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    0n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'USD', number: '999999999951' },
    0n,
  );
  store.seed(
    { id: 'wc', ownerId: 'carol', kind: 'wallet', currency: 'EUR', number: '300000000083' },
    0n,
  );
  store.seed({ id: 'psp-EUR', ownerId: 'system:psp', kind: 'external', currency: 'EUR' }, 0n);
  const ref = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store)],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('PUT /profile and GET /profile', () => {
  it('stores a display name for the caller and returns it', async () => {
    const put = await as('bob', http().put('/profile')).send({ displayName: '  Bob   Keller ' });
    const get = await as('bob', http().get('/profile'));

    expect(put.status).toBe(200);
    expect(put.body).toEqual({ displayName: 'Bob Keller' });
    expect(get.body).toEqual({ displayName: 'Bob Keller' });
  });
  it('has no name until one is set, and keeps each user’s name apart', async () => {
    await as('bob', http().put('/profile')).send({ displayName: 'Bob Keller' });

    expect((await as('alice', http().get('/profile'))).body).toEqual({ displayName: null });
  });
  it('replaces the previous name', async () => {
    await as('bob', http().put('/profile')).send({ displayName: 'Bob Keller' });
    await as('bob', http().put('/profile')).send({ displayName: 'Robert K' });

    expect((await as('bob', http().get('/profile'))).body).toEqual({ displayName: 'Robert K' });
  });
  it.each([
    ['empty', { displayName: '' }],
    ['digits', { displayName: 'Bob 2' }],
    ['markup', { displayName: '<b>Bob</b>' }],
    ['too long', { displayName: 'x'.repeat(61) }],
    ['not text', { displayName: 5 }],
    ['missing', {}],
    ['an unexpected field', { displayName: 'Bob', ownerId: 'alice' }],
  ])('answers 400 for %s', async (_name, body) => {
    const res = await as('bob', http().put('/profile')).send(body);

    expect(res.status).toBe(400);
  });
  it('answers 401 without a user', async () => {
    expect((await as(null, http().put('/profile')).send({ displayName: 'Bob' })).status).toBe(401);
    expect((await as(null, http().get('/profile'))).status).toBe(401);
  });
});

describe('GET /accounts/lookup?number=', () => {
  it('shows who would receive the money, masked, with the currency', async () => {
    await as('bob', http().put('/profile')).send({ displayName: 'Bob Keller' });

    const res = await as('alice', http().get('/accounts/lookup')).query({
      number: '9999 9999 9951',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ number: '9999 9999 9951', currency: 'USD', holder: 'Bob K.' });
  });
  it('shows no holder when the owner has not set a name, and never an id or an owner', async () => {
    const res = await as('alice', http().get('/accounts/lookup')).query({ number: '999999999951' });

    expect(res.body).toEqual({ number: '9999 9999 9951', currency: 'USD' });
    expect(JSON.stringify(res.body)).not.toMatch(/wb|bob|ownerId|balance/);
  });
  it('never returns the full name', async () => {
    await as('bob', http().put('/profile')).send({ displayName: 'Bob Middle Keller' });

    const res = await as('alice', http().get('/accounts/lookup')).query({ number: '999999999951' });

    expect(JSON.stringify(res.body)).not.toMatch(/Middle|eller/);
  });
  it('answers 404 for a well-formed number nobody owns and for a provider account', async () => {
    const unknown = await as('alice', http().get('/accounts/lookup')).query({
      number: '400000000078',
    });
    const provider = await as('alice', http().get('/accounts/lookup')).query({ number: 'psp-EUR' });

    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ code: 'account_not_found' });
    expect(provider.status).toBe(400);
  });
  it('does not resolve a provider account even if it somehow had a number', async () => {
    store.seed(
      {
        id: 'odd',
        ownerId: 'system:psp',
        kind: 'external',
        currency: 'EUR',
        number: '400000000078',
      },
      0n,
    );

    const res = await as('alice', http().get('/accounts/lookup')).query({ number: '400000000078' });

    expect(res.status).toBe(404);
  });
  it.each([
    ['wrong check digits', '999999999915'],
    ['not a number', 'abc'],
    ['an internal id', 'wb'],
    ['too long', '9'.repeat(41)],
  ])('answers 400 for %s', async (_name, number) => {
    expect((await as('alice', http().get('/accounts/lookup')).query({ number })).status).toBe(400);
  });
  it('answers 400 without a number and 401 without a user', async () => {
    expect((await as('alice', http().get('/accounts/lookup'))).status).toBe(400);
    expect(
      (await as(null, http().get('/accounts/lookup')).query({ number: '999999999951' })).status,
    ).toBe(401);
  });
  it('does not shadow the account route: a real account id still works', async () => {
    expect((await as('alice', http().get('/accounts/wa'))).status).toBe(200);
  });
});
