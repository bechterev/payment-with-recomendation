import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountRecord } from '../ports.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

const NUMBERS = { alice: '100000000093', bob: '999999999951', bobUsd: '200000000088' } as const;
const wallet = (
  id: string,
  ownerId: string,
  number: string,
  currency: 'EUR' | 'USD' = 'EUR',
): AccountRecord => ({ id, ownerId, kind: 'wallet', currency, number });
const validBody = {
  fromAccountId: 'acc-alice',
  toAccountNumber: NUMBERS.bob,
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
  store.seed(wallet('acc-alice', 'alice', NUMBERS.alice), 1000n);
  store.seed(wallet('acc-bob', 'bob', NUMBERS.bob), 0n);
  store.seed(wallet('acc-bob-usd', 'bob', NUMBERS.bobUsd, 'USD'), 0n);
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
      toAccountNumber: '9999 9999 9951',
      amount: { value: '100', currency: 'EUR' },
    });
    // The recipient's internal id never leaves the service.
    expect(res.body).not.toHaveProperty('toAccountId');
    expect(JSON.stringify(res.body)).not.toContain('acc-bob');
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
    ['missing destination', { toAccountNumber: undefined }],
    ['the old internal id field', { toAccountId: 'acc-bob', toAccountNumber: undefined }],
    ['a number with wrong check digits', { toAccountNumber: '999999999915' }],
    ['an internal id as the number', { toAccountNumber: 'acc-bob' }],
    ['a number that is too long', { toAccountNumber: '9'.repeat(41) }],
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

  it('answers 404 for a well-formed number nobody owns', async () => {
    const res = await post({ body: { ...validBody, toAccountNumber: '400000000078' } });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'account_not_found' });
    expect(store.balance('acc-alice')).toBe(1000n);
  });
  it('accepts the number as printed, with spaces or dashes', async () => {
    const spaced = await post({
      key: 'k-spaced',
      body: { ...validBody, toAccountNumber: ' 9999 9999 9951 ' },
    });
    const dashed = await post({
      key: 'k-dashed',
      body: { ...validBody, toAccountNumber: '9999-9999-9951' },
    });

    expect([spaced.status, dashed.status]).toEqual([201, 201]);
    expect(store.balance('acc-bob')).toBe(200n);
  });
  it('replays the same request however the number is written', async () => {
    const first = await post();
    const again = await post({ body: { ...validBody, toAccountNumber: '9999 9999 9951' } });

    expect(again.status).toBe(200);
    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id);
    expect(store.balance('acc-bob')).toBe(100n);
  });

  it('answers 422 on a currency mismatch', async () => {
    const res = await post({ body: { ...validBody, toAccountNumber: NUMBERS.bobUsd } });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'currency_mismatch' });
  });

  it('answers 422 for a transfer to the same account', async () => {
    const res = await post({ body: { ...validBody, toAccountNumber: NUMBERS.alice } });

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
