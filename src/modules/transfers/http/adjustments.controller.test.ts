import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

const NUMBERS = { alice: '100000000093', bob: '999999999951', carol: '300000000083' } as const;

let app: INestApplication;
let store: InMemoryStore;
const http = (): request.Agent => request(app.getHttpServer() as Server);

interface View {
  id: string;
  status: string;
  kind?: string;
  relatedTransferId?: string;
  reason?: string;
  fromAccountId: string;
  toAccountNumber?: string;
  amount: { value: string; currency: string };
}

/** alice pays bob 400 through the real API. */
const pay = async (cents = '400'): Promise<View> =>
  (
    await http()
      .post('/transfers')
      .set('x-user-id', 'alice')
      .set('idempotency-key', `pay-${String(store.transferCount())}`)
      .send({
        fromAccountId: 'wa',
        toAccountNumber: NUMBERS.bob,
        amount: { value: cents, currency: 'EUR' },
      })
  ).body as View;
const refund = (
  id: string,
  over: { user?: string | null; key?: string | null; body?: unknown } = {},
): request.Test => {
  const req = http().post(`/transfers/${id}/refund`);
  if (over.user !== null) void req.set('x-user-id', over.user ?? 'bob');
  if (over.key !== null) void req.set('idempotency-key', over.key ?? 'refund-1');
  return req.send(over.body ?? {});
};
const reverse = (
  id: string,
  over: { user?: string | null; roles?: string; key?: string | null; body?: unknown } = {},
): request.Test => {
  const req = http().post(`/operator/transfers/${id}/reverse`);
  if (over.user !== null) void req.set('x-user-id', over.user ?? 'ops');
  if (over.roles !== '') void req.set('x-roles', over.roles ?? 'operator');
  if (over.key !== null) void req.set('idempotency-key', over.key ?? 'reverse-1');
  return req.send(over.body ?? { reason: 'duplicate payment' });
};

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: NUMBERS.alice },
    1000n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: NUMBERS.bob },
    0n,
  );
  store.seed(
    { id: 'wc', ownerId: 'carol', kind: 'wallet', currency: 'EUR', number: NUMBERS.carol },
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

describe('POST /transfers/:id/refund', () => {
  it('returns the money to the payer: 201, a refund transfer that points at the payment', async () => {
    const payment = await pay();

    const res = await refund(payment.id, { body: { amount: { value: '150', currency: 'EUR' } } });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'refund',
      relatedTransferId: payment.id,
      status: 'completed',
      fromAccountId: 'wb',
      toAccountNumber: '1000 0000 0093',
      amount: { value: '150', currency: 'EUR' },
    });
    expect(res.body).not.toHaveProperty('toAccountId');
    expect([store.balance('wa'), store.balance('wb')]).toEqual([750n, 250n]);
  });
  it('refunds everything that is left when the body is empty', async () => {
    const payment = await pay();
    await refund(payment.id, { key: 'r1', body: { amount: { value: '100', currency: 'EUR' } } });

    const res = await refund(payment.id, { key: 'r2' });

    expect((res.body as View).amount.value).toBe('300');
    expect(store.balance('wa')).toBe(1000n);
  });
  it('replays an identical request: 200, flagged, money moved once', async () => {
    const payment = await pay();
    const first = await refund(payment.id);

    const again = await refund(payment.id);

    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect((again.body as View).id).toBe((first.body as View).id);
    expect(store.balance('wa')).toBe(1000n);
  });
  it('answers 409 when the key is reused for another amount', async () => {
    const payment = await pay();
    await refund(payment.id, { body: { amount: { value: '100', currency: 'EUR' } } });

    const res = await refund(payment.id, { body: { amount: { value: '101', currency: 'EUR' } } });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'idempotency_conflict' });
  });
  it('answers 422 refund_too_large for more than was paid and moves nothing', async () => {
    const payment = await pay();

    const res = await refund(payment.id, { body: { amount: { value: '401', currency: 'EUR' } } });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'refund_too_large' });
    expect(store.balance('wa')).toBe(600n);
  });
  it('answers 422 insufficient_funds when the recipient has spent the money', async () => {
    const payment = await pay();
    await http()
      .post('/transfers')
      .set('x-user-id', 'bob')
      .set('idempotency-key', 'spend')
      .send({
        fromAccountId: 'wb',
        toAccountNumber: NUMBERS.carol,
        amount: { value: '400', currency: 'EUR' },
      });

    const res = await refund(payment.id);

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'insufficient_funds' });
  });
  it.each([
    ['the payer', 'alice'],
    ['a stranger', 'carol'],
  ])('answers 404 for %s, the same as for an unknown id', async (_who, user) => {
    const payment = await pay();

    const forbidden = await refund(payment.id, { user });
    const unknown = await refund('does-not-exist', { user });

    expect(forbidden.status).toBe(404);
    expect(forbidden.body).toEqual(unknown.body);
    expect(forbidden.body).toMatchObject({ code: 'transfer_not_found' });
    expect(store.balance('wa')).toBe(600n);
  });
  it('answers 422 not_refundable for a provider top-up', async () => {
    store.seedTransfer({
      id: 'topup-1',
      ownerId: 'system:psp',
      fromAccountId: 'psp-EUR',
      toAccountId: 'wc',
      amount: { amount: 500n, currency: 'EUR' },
      status: 'completed',
      createdAt: new Date(0),
    });

    const res = await refund('topup-1', { user: 'carol' });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'not_refundable' });
  });
  it('answers 401 without a user and 400 without a key', async () => {
    const payment = await pay();

    expect((await refund(payment.id, { user: null })).status).toBe(401);
    expect((await refund(payment.id, { key: null })).status).toBe(400);
  });
  it.each([
    ['an amount as a JSON number', { amount: { value: 100, currency: 'EUR' } }],
    ['a zero amount', { amount: { value: '0', currency: 'EUR' } }],
    ['a negative amount', { amount: { value: '-5', currency: 'EUR' } }],
    ['an unknown currency', { amount: { value: '5', currency: 'XXX' } }],
    ['an unexpected field', { amount: { value: '5', currency: 'EUR' }, to: 'wc' }],
    ['an unexpected field alone', { toAccountNumber: NUMBERS.carol }],
  ])('answers 400 for %s', async (_name, body) => {
    const payment = await pay();

    const res = await refund(payment.id, { body });

    expect(res.status).toBe(400);
    expect(store.balance('wa')).toBe(600n);
  });
});

describe('POST /operator/transfers/:id/reverse', () => {
  it('reverses a payment: 201, the original shows as reversed in history', async () => {
    const payment = await pay();

    const res = await reverse(payment.id, { body: { reason: 'sent to the wrong person' } });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'reversal',
      relatedTransferId: payment.id,
      reason: 'sent to the wrong person',
      fromAccountId: 'wb',
      toAccountNumber: '1000 0000 0093',
    });
    expect([store.balance('wa'), store.balance('wb')]).toEqual([1000n, 0n]);
    const history = await http().get('/accounts/wa/history').set('x-user-id', 'alice');
    expect(
      (history.body as { items: { transferId: string; status: string; kind: string }[] }).items,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ transferId: payment.id, status: 'reversed', kind: 'payment' }),
        expect.objectContaining({ kind: 'reversal' }),
      ]),
    );
  });
  it('answers 403 to an ordinary signed-in user, 401 to nobody, and moves nothing', async () => {
    const payment = await pay();

    expect((await reverse(payment.id, { user: 'alice', roles: '' })).status).toBe(403);
    expect((await reverse(payment.id, { user: 'bob', roles: '' })).status).toBe(403);
    expect((await reverse(payment.id, { user: null, roles: '' })).status).toBe(401);
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);
  });
  it('answers 422 not_reversible the second time and after a refund', async () => {
    const first = await pay();
    const second = await pay('50');
    await reverse(first.id);
    await refund(second.id, { body: { amount: { value: '10', currency: 'EUR' } } });

    const again = await reverse(first.id, { key: 'again' });
    const afterRefund = await reverse(second.id, { key: 'other' });

    expect([again.status, afterRefund.status]).toEqual([422, 422]);
    expect(again.body).toMatchObject({ code: 'not_reversible' });
  });
  it('answers 404 for an unknown transfer and 422 insufficient_funds when the money is gone', async () => {
    const payment = await pay();
    await http()
      .post('/transfers')
      .set('x-user-id', 'bob')
      .set('idempotency-key', 'spend')
      .send({
        fromAccountId: 'wb',
        toAccountNumber: NUMBERS.carol,
        amount: { value: '400', currency: 'EUR' },
      });

    expect((await reverse('nope')).status).toBe(404);
    const res = await reverse(payment.id);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'insufficient_funds' });
  });
  it.each([
    ['no reason', {}],
    ['an empty reason', { reason: '' }],
    ['a blank reason', { reason: '   ' }],
    ['a reason that is too long', { reason: 'x'.repeat(201) }],
    ['a reason that is not text', { reason: 5 }],
    ['an unexpected field', { reason: 'ok', amount: { value: '1', currency: 'EUR' } }],
  ])('answers 400 for %s', async (_name, body) => {
    const payment = await pay();

    const res = await reverse(payment.id, { body });

    expect(res.status).toBe(400);
    expect(store.balance('wa')).toBe(600n);
  });
  it('requires the idempotency key', async () => {
    const payment = await pay();

    expect((await reverse(payment.id, { key: null })).status).toBe(400);
  });
});

describe('history of corrections', () => {
  it('shows a refund on both sides with its kind', async () => {
    const payment = await pay();
    await refund(payment.id, { body: { amount: { value: '100', currency: 'EUR' } } });

    const alice = await http().get('/accounts/wa/history').set('x-user-id', 'alice');
    const bob = await http().get('/accounts/wb/history').set('x-user-id', 'bob');

    for (const res of [alice, bob]) {
      expect((res.body as { items: { kind: string }[] }).items.map((i) => i.kind).sort()).toEqual([
        'payment',
        'refund',
      ]);
    }
  });
});
