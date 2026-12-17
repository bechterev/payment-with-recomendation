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
type As = { user?: string | null; roles?: string; key?: string | null; body?: unknown };
const operatorCall = (req: request.Test, over: As, defaultUser: string): request.Test => {
  if (over.user !== null) void req.set('x-user-id', over.user ?? defaultUser);
  if (over.roles !== '') void req.set('x-roles', over.roles ?? 'operator');
  if (over.key !== null && over.key !== undefined) void req.set('idempotency-key', over.key);
  return req;
};
/** An operator asks for a reversal; the idempotency key is required, so it defaults to a fresh one. */
let requestKeys = 0;
const askReversal = (id: string, over: As = {}): request.Test =>
  operatorCall(
    http().post('/operator/reversal-requests'),
    { key: over.key === undefined ? `ask-${String((requestKeys += 1))}` : over.key, ...over },
    'ops-1',
  ).send(over.body ?? { transferId: id, reason: 'duplicate payment' });
const approveReversal = (requestId: string, over: As = {}): request.Test =>
  operatorCall(http().post(`/operator/reversal-requests/${requestId}/approve`), over, 'ops-2').send(
    {},
  );
const rejectReversal = (requestId: string, over: As = {}): request.Test =>
  operatorCall(http().post(`/operator/reversal-requests/${requestId}/reject`), over, 'ops-2').send(
    over.body ?? {},
  );
const listReversals = (query = '', over: As = {}): request.Test =>
  operatorCall(http().get(`/operator/reversal-requests${query}`), over, 'ops-2');
/** Two operators undo a payment: ops-1 asks, ops-2 approves. */
const reverse = async (id: string, reason = 'duplicate payment'): Promise<request.Response> => {
  const asked = await askReversal(id, { body: { transferId: id, reason } });
  return approveReversal((asked.body as { id: string }).id);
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

describe('reversals need two operators', () => {
  it('asks, approves, and the money goes back: the original shows as reversed in history', async () => {
    const payment = await pay();

    const asked = await askReversal(payment.id, {
      body: { transferId: payment.id, reason: 'sent to the wrong person' },
    });
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({
      transferId: payment.id,
      reason: 'sent to the wrong person',
      requestedBy: 'ops-1',
      status: 'pending',
    });
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);

    const approved = await approveReversal((asked.body as { id: string }).id);

    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      request: { status: 'approved', requestedBy: 'ops-1', decidedBy: 'ops-2' },
      reversal: {
        kind: 'reversal',
        relatedTransferId: payment.id,
        reason: 'sent to the wrong person',
        fromAccountId: 'wb',
        toAccountNumber: '1000 0000 0093',
      },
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
  it('refuses the operator who asked: 403 same_operator, and nothing moves', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id);

    const res = await approveReversal((asked.body as { id: string }).id, { user: 'ops-1' });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'same_operator' });
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);
  });
  it('answers 403 to an ordinary signed-in user and 401 to nobody, on every operator route', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id);
    const id = (asked.body as { id: string }).id;

    for (const call of [
      (o: As) => askReversal(payment.id, o),
      (o: As) => approveReversal(id, o),
      (o: As) => rejectReversal(id, o),
      (o: As) => listReversals('', o),
    ]) {
      expect((await call({ user: 'alice', roles: '' })).status).toBe(403);
      expect((await call({ user: null, roles: '' })).status).toBe(401);
    }
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);
  });
  it('has no one-step reversal any more', async () => {
    const payment = await pay();

    const res = await http()
      .post(`/operator/transfers/${payment.id}/reverse`)
      .set('x-user-id', 'ops-1')
      .set('x-roles', 'operator')
      .set('idempotency-key', 'k')
      .send({ reason: 'duplicate payment' });

    expect(res.status).toBe(404);
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);
  });
  it('answers 409 for a second pending request on the same payment, and allows one after a rejection', async () => {
    const payment = await pay();
    const first = await askReversal(payment.id);

    const second = await askReversal(payment.id, { user: 'ops-3' });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'reversal_already_requested' });

    await rejectReversal((first.body as { id: string }).id, { body: { note: 'not needed' } });
    expect((await askReversal(payment.id)).status).toBe(201);
  });
  it('answers 422 not_reversible for a payment that was reversed or partly refunded, 404 for an unknown one', async () => {
    const first = await pay();
    const second = await pay('50');
    await reverse(first.id);
    await refund(second.id, { body: { amount: { value: '10', currency: 'EUR' } } });

    const again = await askReversal(first.id);
    const afterRefund = await askReversal(second.id);

    expect([again.status, afterRefund.status]).toEqual([422, 422]);
    expect(again.body).toMatchObject({ code: 'not_reversible' });
    expect((await askReversal('nope')).status).toBe(404);
  });
  it('answers 422 insufficient_funds on approval when the money is gone, and the request stays pending', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id);
    await http()
      .post('/transfers')
      .set('x-user-id', 'bob')
      .set('idempotency-key', 'spend')
      .send({
        fromAccountId: 'wb',
        toAccountNumber: NUMBERS.carol,
        amount: { value: '400', currency: 'EUR' },
      });

    const res = await approveReversal((asked.body as { id: string }).id);

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'insufficient_funds' });
    const pending = await listReversals('?status=pending');
    expect((pending.body as { id: string }[]).map((r) => r.id)).toEqual([
      (asked.body as { id: string }).id,
    ]);
  });
  it('replays a request for the same key (200 + header) and an approval by the same operator', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id, { key: 'same' });
    const id = (asked.body as { id: string }).id;

    const again = await askReversal(payment.id, { key: 'same' });
    await approveReversal(id);
    const approvedAgain = await approveReversal(id);

    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect((again.body as { id: string }).id).toBe(id);
    expect(approvedAgain.status).toBe(200);
    expect(approvedAgain.headers['idempotent-replayed']).toBe('true');
    expect(store.balance('wa')).toBe(1000n);
  });
  it('answers 409 reversal_request_decided to another operator after the decision, 404 for an unknown request', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id);
    const id = (asked.body as { id: string }).id;
    await approveReversal(id);

    const late = await approveReversal(id, { user: 'ops-3' });
    const rejectLate = await rejectReversal(id, { user: 'ops-3' });

    expect([late.status, rejectLate.status]).toEqual([409, 409]);
    expect(late.body).toMatchObject({ code: 'reversal_request_decided' });
    expect((await approveReversal('nope')).status).toBe(404);
    expect((await approveReversal('nope')).body).toMatchObject({
      code: 'reversal_request_not_found',
    });
  });
  it('rejects a request with a note and moves nothing', async () => {
    const payment = await pay();
    const asked = await askReversal(payment.id);

    const res = await rejectReversal((asked.body as { id: string }).id, {
      body: { note: 'customer withdrew the dispute' },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'rejected',
      decidedBy: 'ops-2',
      note: 'customer withdrew the dispute',
    });
    expect([store.balance('wa'), store.balance('wb')]).toEqual([600n, 400n]);
  });
  it('lists requests, newest first, filtered by status; refuses an unknown status', async () => {
    const a = await pay();
    const b = await pay('50');
    const first = await askReversal(a.id);
    const second = await askReversal(b.id);
    await rejectReversal((first.body as { id: string }).id);

    const all = await listReversals();
    const pending = await listReversals('?status=pending');

    expect((all.body as unknown[]).length).toBe(2);
    expect((pending.body as { id: string }[]).map((r) => r.id)).toEqual([
      (second.body as { id: string }).id,
    ]);
    expect((await listReversals('?status=bogus')).status).toBe(400);
  });
  it.each([
    ['no reason', { transferId: 't' }],
    ['an empty reason', { transferId: 't', reason: '' }],
    ['a blank reason', { transferId: 't', reason: '   ' }],
    ['a reason that is too long', { transferId: 't', reason: 'x'.repeat(201) }],
    ['a reason that is not text', { transferId: 't', reason: 5 }],
    ['no transfer id', { reason: 'ok' }],
    ['an unexpected field', { transferId: 't', reason: 'ok', amount: 1 }],
  ])('answers 400 for %s', async (_name, body) => {
    const res = await askReversal('t', { body });

    expect(res.status).toBe(400);
  });
  it('requires the idempotency key to ask, but not to approve or reject', async () => {
    const payment = await pay();

    expect((await askReversal(payment.id, { key: null })).status).toBe(400);
    const asked = await askReversal(payment.id);
    expect((await rejectReversal((asked.body as { id: string }).id, { key: null })).status).toBe(
      200,
    );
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
