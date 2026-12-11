import type { Server } from 'node:http';
import { Module, type DynamicModule } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountRecord } from '../ports.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { ACCOUNT_REPOSITORY, UNIT_OF_WORK } from '../tokens.js';
import { TransfersModule } from '../transfers.module.js';

@Module({})
class TestPersistenceModule {}
const persistence = (store: InMemoryStore): DynamicModule => ({
  module: TestPersistenceModule,
  global: true,
  providers: [
    { provide: UNIT_OF_WORK, useValue: store.uow },
    { provide: ACCOUNT_REPOSITORY, useValue: store.accounts },
  ],
  exports: [UNIT_OF_WORK, ACCOUNT_REPOSITORY],
});

const wallet = (id: string, ownerId: string, currency: 'EUR' | 'USD' = 'EUR'): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency,
});
const validBody = {
  fromAccountId: 'acc-alice',
  toAccountId: 'acc-bob',
  amount: { value: '100', currency: 'EUR' },
};

let app: INestApplication;
let store: InMemoryStore;

const post = (
  over: { user?: string | null; key?: string | null; body?: unknown } = {},
): request.Test => {
  // getHttpServer() is typed `any`; it is a node:http Server.
  const req = request(app.getHttpServer() as Server).post('/transfers');
  if (over.user !== null) void req.set('x-user-id', over.user ?? 'alice');
  if (over.key !== null) void req.set('idempotency-key', over.key ?? 'key-1');
  return req.send(over.body ?? validBody);
};

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(wallet('acc-alice', 'alice'), 1000n);
  store.seed(wallet('acc-bob', 'bob'), 0n);
  store.seed(wallet('acc-bob-usd', 'bob', 'USD'), 0n);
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

describe('POST /transfers', () => {
  it('creates a transfer: 201 with amounts as strings and an ISO timestamp', async () => {
    const res = await post();

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'completed',
      fromAccountId: 'acc-alice',
      toAccountId: 'acc-bob',
      amount: { value: '100', currency: 'EUR' },
    });
    expect(typeof (res.body as { id: unknown }).id).toBe('string');
    expect(new Date((res.body as { createdAt: string }).createdAt).toISOString()).toBe(
      (res.body as { createdAt: string }).createdAt,
    );
    expect(store.balance('acc-alice')).toBe(900n);
    expect(store.balance('acc-bob')).toBe(100n);
  });

  it('replays an identical request: 200, same transfer, flagged, money moved once', async () => {
    const first = await post();
    const again = await post();

    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id);
    expect(store.balance('acc-alice')).toBe(900n);
  });

  it('answers 409 when the key is reused for a different request', async () => {
    await post();
    const res = await post({ body: { ...validBody, amount: { value: '101', currency: 'EUR' } } });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ statusCode: 409, code: 'idempotency_conflict' });
  });

  it('answers 401 without a user', async () => {
    const res = await post({ user: null });
    expect(res.status).toBe(401);
    expect(store.balance('acc-alice')).toBe(1000n);
  });

  it.each([null, '', 'has space', 'x'.repeat(129)])(
    'answers 400 for Idempotency-Key %j',
    async (key) => {
      const res = await post({ key });
      expect(res.status).toBe(400);
      expect(store.balance('acc-alice')).toBe(1000n);
    },
  );

  it.each([
    ['fractional amount', { amount: { value: '10.5', currency: 'EUR' } }],
    ['negative amount', { amount: { value: '-5', currency: 'EUR' } }],
    ['zero amount', { amount: { value: '0', currency: 'EUR' } }],
    ['leading zeros', { amount: { value: '007', currency: 'EUR' } }],
    ['too many digits', { amount: { value: '1'.repeat(19), currency: 'EUR' } }],
    ['amount as a JSON number', { amount: { value: 100, currency: 'EUR' } }],
    ['unknown currency', { amount: { value: '100', currency: 'XXX' } }],
    ['missing destination', { toAccountId: undefined }],
    ['unexpected field', { ownerId: 'mallory' }],
    ['unexpected field inside amount', { amount: { value: '100', currency: 'EUR', fee: '1' } }],
  ])('answers 400 for %s', async (_name, patch) => {
    const res = await post({ body: { ...validBody, ...patch } });

    expect(res.status).toBe(400);
    expect(store.balance('acc-alice')).toBe(1000n);
  });

  it('answers 422 with a stable code on insufficient funds', async () => {
    const res = await post({ body: { ...validBody, amount: { value: '1001', currency: 'EUR' } } });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ statusCode: 422, code: 'insufficient_funds' });
    expect(store.balance('acc-alice')).toBe(1000n);
  });

  it("answers 404 when debiting someone else's account", async () => {
    const res = await post({ user: 'mallory' });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'account_not_found' });
    expect(store.balance('acc-alice')).toBe(1000n);
  });

  it('answers 404 for an unknown destination', async () => {
    const res = await post({ body: { ...validBody, toAccountId: 'nope' } });
    expect(res.status).toBe(404);
  });

  it('answers 422 on a currency mismatch', async () => {
    const res = await post({ body: { ...validBody, toAccountId: 'acc-bob-usd' } });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'currency_mismatch' });
  });

  it('answers 422 for a transfer to the same account', async () => {
    const res = await post({ body: { ...validBody, toAccountId: 'acc-alice' } });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'invalid_transfer' });
  });

  it('hides internal error details behind a plain 500 and moves no money', async () => {
    store.beforeLedgerAppend = () => {
      throw new Error('secret database detail');
    };
    const res = await post();

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect(store.balance('acc-alice')).toBe(1000n);
  });
});
