import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';
import { RATE_RULES } from './rate-rules.js';

let app: INestApplication;
const http = (): request.Agent => request(app.getHttpServer() as Server);

beforeEach(async () => {
  const store = new InMemoryStore();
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

/** Calls a route `limit + 1` times as `user`: every call within the budget passes, the next is refused. */
const exhaust = async (
  limit: number,
  call: (user: string) => request.Test,
  user = 'alice',
): Promise<{ within: number[]; over: request.Response }> => {
  const within: number[] = [];
  for (let i = 0; i < limit; i += 1) within.push((await call(user)).status);
  return { within, over: await call(user) };
};

const signed = (user: string, req: request.Test): request.Test =>
  req.set('x-user-id', user).set('x-roles', user === 'ops' ? 'operator' : '');

describe('rate limits on money and enumeration routes', () => {
  const cases: [string, number, (user: string) => request.Test][] = [
    [
      'GET /accounts/lookup',
      RATE_RULES.lookup.limit,
      (u) => signed(u, http().get('/accounts/lookup').query({ number: '100000000093' })),
    ],
    [
      'PUT /profile',
      RATE_RULES.profile.limit,
      (u) => signed(u, http().put('/profile')).send({ displayName: 'Alice A' }),
    ],
    [
      'POST /transfers',
      RATE_RULES.transfer.limit,
      (u) => signed(u, http().post('/transfers')).send({}),
    ],
    [
      'POST /transfers/:id/refund',
      RATE_RULES.refund.limit,
      (u) => signed(u, http().post('/transfers/t1/refund')).send({}),
    ],
    [
      'POST /operator/transfers/:id/reverse',
      RATE_RULES.reversal.limit,
      (u) => signed(u, http().post('/operator/transfers/t1/reverse')).send({}),
    ],
  ];

  it.each(cases)('%s refuses the call after the budget is spent', async (_route, limit, call) => {
    const user = _route.includes('operator') ? 'ops' : 'alice';

    const { within, over } = await exhaust(limit, call, user);

    expect(within).not.toContain(429);
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ statusCode: 429, code: 'rate_limited' });
    expect(Number(over.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('counts a call even when it is rejected as invalid, so bad requests cannot probe for free', async () => {
    const { over } = await exhaust(RATE_RULES.transfer.limit, (u) =>
      signed(u, http().post('/transfers')).send({ nonsense: true }),
    );

    expect(over.status).toBe(429);
  });

  it('spends one user’s budget without touching another’s', async () => {
    await exhaust(RATE_RULES.lookup.limit, (u) =>
      signed(u, http().get('/accounts/lookup').query({ number: '100000000093' })),
    );

    const bob = await signed(
      'bob',
      http().get('/accounts/lookup').query({ number: '100000000093' }),
    );

    expect(bob.status).not.toBe(429);
  });

  it('does not limit the provider webhook: it is authenticated by its signature, not by a user', async () => {
    const statuses = [];
    for (let i = 0; i < 40; i += 1) {
      statuses.push((await http().post('/webhooks/psp').send({})).status);
    }

    expect(statuses).not.toContain(429);
  });
});
