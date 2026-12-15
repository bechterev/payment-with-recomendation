import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signJwt } from '../../../shared/auth/jwt.js';
import { systemClock } from '../../../shared/clock.js';
import { AUTHENTICATOR } from '../../../shared/http/auth.guard.js';
import { bearerAuthenticator } from '../../../shared/http/bearer-authenticator.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

/** The real routes behind the real token check, not the header stand-in the other HTTP tests use. */
const SECRET = 'routes-test-secret-0123456789-abcdefghij';
const NOW_S = Math.floor(systemClock.now().getTime() / 1000);
const rules = { secret: SECRET, issuer: 'payment-ai', audience: 'payment-ai' };
const bearer = (sub: string, over: { exp?: number } = {}): string =>
  `Bearer ${signJwt({ sub, iss: 'payment-ai', aud: 'payment-ai', iat: NOW_S, exp: NOW_S + 300, ...over }, SECRET)}`;

let app: INestApplication;
let store: InMemoryStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    500n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  const ref = await Test.createTestingModule({ imports: [TransfersModule, persistence(store)] })
    .overrideProvider(AUTHENTICATOR)
    .useValue(bearerAuthenticator({ ...rules, clock: systemClock }))
    .compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

const body = {
  fromAccountId: 'wa',
  toAccountNumber: '9999 9999 9951',
  amount: { value: '10', currency: 'EUR' },
};

describe('routes behind bearer tokens', () => {
  it('serves the user named in the token, and only that user’s data', async () => {
    const res = await http().get('/accounts').set('authorization', bearer('alice'));

    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((a) => a.id)).toEqual(['wa']);
  });
  it('moves money for the token’s user', async () => {
    const res = await http()
      .post('/transfers')
      .set('authorization', bearer('alice'))
      .set('idempotency-key', 'k1')
      .send(body);

    expect(res.status).toBe(201);
    expect(store.balance('wb')).toBe(10n);
  });
  it('does not let a caller claim a user through the old header, with or without a token', async () => {
    const plain = await http().get('/accounts').set('x-user-id', 'alice');
    const mixed = await http()
      .get('/accounts/wa')
      .set('authorization', bearer('bob'))
      .set('x-user-id', 'alice');

    expect(plain.status).toBe(401);
    // bob's token wins, and bob does not own wa
    expect(mixed.status).toBe(404);
  });
  it('refuses to spend from someone else’s account with a valid token of another user', async () => {
    const res = await http()
      .post('/transfers')
      .set('authorization', bearer('bob'))
      .set('idempotency-key', 'k1')
      .send(body);

    expect(res.status).toBe(404);
    expect(store.balance('wa')).toBe(500n);
  });
  it.each([
    ['GET', '/accounts'],
    ['POST', '/accounts'],
    ['GET', '/accounts/wa'],
    ['GET', '/accounts/wa/history'],
    ['POST', '/transfers'],
  ] as const)('answers 401 on %s %s with an expired token', async (method, path) => {
    const req = method === 'GET' ? http().get(path) : http().post(path);
    const res = await req.set('authorization', bearer('alice', { exp: NOW_S - 1 })).send({});

    expect(res.status).toBe(401);
  });
});
