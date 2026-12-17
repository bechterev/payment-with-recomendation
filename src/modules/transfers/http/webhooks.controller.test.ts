import type { Server } from 'node:http';
import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MetricsRegistry } from '../../../shared/observability/registry.js';
import { signatureHeader } from '../psp-signature.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence, TEST_PSP_SECRET } from '../testing/test-module.js';
import { CLOCK } from '../tokens.js';
import { PSP_OWNER, pspAccountId } from '../topup-service.js';
import { TransfersModule } from '../transfers.module.js';

const NOW = 1_700_000_000;
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest's options type extends a class that only has plain fields
const appOptions: NestApplicationOptions = { rawBody: true };
let app: INestApplication;
let store: InMemoryStore;

const http = (): request.Agent => request(app.getHttpServer() as Server);
const event = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'evt_1',
  type: 'payment.succeeded',
  walletId: 'w1',
  amount: { value: '500', currency: 'EUR' },
  ...over,
});
/** Sends exactly the signed bytes, like a real provider. */
const deliver = (
  payload: unknown,
  opts: { secret?: string; at?: number; header?: string | null } = {},
): request.Test => {
  const raw = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const header =
    opts.header === undefined
      ? signatureHeader(opts.secret ?? TEST_PSP_SECRET, opts.at ?? NOW, raw)
      : opts.header;
  const req = http().post('/webhooks/psp').set('content-type', 'application/json');
  return (header === null ? req : req.set('x-psp-signature', header)).send(raw.toString());
};

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );
  store.seed({ id: 'w1', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 0n);
  const moduleRef = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store)],
  })
    .overrideProvider(CLOCK)
    .useValue({ now: () => new Date(NOW * 1000) })
    .compile();
  app = moduleRef.createNestApplication(appOptions);
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('POST /webhooks/psp', () => {
  it('credits the wallet for a correctly signed event', async () => {
    const res = await deliver(event());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'credited' });
    expect(store.balance('w1')).toBe(500n);
  });
  it('answers 200 duplicate for a re-delivered event and credits only once', async () => {
    await deliver(event());
    const res = await deliver(event());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'duplicate' });
    expect(store.balance('w1')).toBe(500n);
  });
  it('answers 409 when an event id is reused with a different amount', async () => {
    await deliver(event());
    const res = await deliver(event({ amount: { value: '900', currency: 'EUR' } }));

    expect(res.status).toBe(409);
    expect(store.balance('w1')).toBe(500n);
  });

  describe('authenticity: nothing happens without a valid signature', () => {
    it.each([
      ['missing signature', { header: null }],
      ['garbage signature', { header: 'nope' }],
      ['wrong secret', { secret: 'another-secret-0123456789' }],
      ['stale timestamp (replay of a captured request)', { at: NOW - 301 }],
      ['timestamp from the future', { at: NOW + 301 }],
    ])('answers 401 for %s', async (_name, opts) => {
      const res = await deliver(event(), opts);

      expect(res.status).toBe(401);
      expect(store.balance('w1')).toBe(0n);
      expect(store.transferCount()).toBe(0);
    });
    it('answers 401 when the body was altered after signing', async () => {
      const signed = Buffer.from(JSON.stringify(event()));
      const header = signatureHeader(TEST_PSP_SECRET, NOW, signed);
      const res = await http()
        .post('/webhooks/psp')
        .set('content-type', 'application/json')
        .set('x-psp-signature', header)
        .send(JSON.stringify(event({ amount: { value: '999999', currency: 'EUR' } })));

      expect(res.status).toBe(401);
      expect(store.balance('w1')).toBe(0n);
    });
    it('does not accept a user header as authentication', async () => {
      const res = await http()
        .post('/webhooks/psp')
        .set('x-user-id', PSP_OWNER)
        .set('content-type', 'application/json')
        .send(JSON.stringify(event()));

      expect(res.status).toBe(401);
    });
  });

  describe('validation (signed but malformed)', () => {
    it.each([
      ['unknown event type', event({ type: 'payment.refunded' })],
      ['extra field', event({ extra: 1 })],
      ['zero amount', event({ amount: { value: '0', currency: 'EUR' } })],
      ['negative amount', event({ amount: { value: '-5', currency: 'EUR' } })],
      ['float amount', event({ amount: { value: '1.5', currency: 'EUR' } })],
      ['bad currency', event({ amount: { value: '5', currency: 'GBP' } })],
      ['bad event id', event({ id: 'has space' })],
      ['not an object', '[]'],
    ])('answers 400 for %s', async (_name, payload) => {
      const res = await deliver(payload);

      expect(res.status).toBe(400);
      expect(store.balance('w1')).toBe(0n);
    });
  });

  it('answers 404 for a wallet that does not exist', async () => {
    const res = await deliver(event({ walletId: 'nope' }));

    expect(res.status).toBe(404);
  });
  it('lets the credited user spend the money through the normal transfer API', async () => {
    store.seed(
      { id: 'w2', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
      0n,
    );
    await deliver(event());

    const res = await http()
      .post('/transfers')
      .set('x-user-id', 'alice')
      .set('idempotency-key', 'k1')
      .send({
        fromAccountId: 'w1',
        toAccountNumber: '9999 9999 9951',
        amount: { value: '200', currency: 'EUR' },
      });

    expect(res.status).toBe(201);
    expect(store.balance('w1')).toBe(300n);
    expect(store.balance('w2')).toBe(200n);
  });
});

describe('the PSP identity cannot be claimed by a caller', () => {
  it.each(['system:psp', 'system:anything'])('rejects x-user-id %s with 401', async (id) => {
    const res = await http().post('/accounts').set('x-user-id', id).send({ currency: 'EUR' });

    expect(res.status).toBe(401);
  });
  it('cannot drain the PSP account through POST /transfers', async () => {
    const res = await http()
      .post('/transfers')
      .set('x-user-id', PSP_OWNER)
      .set('idempotency-key', 'k1')
      .send({
        fromAccountId: pspAccountId('EUR'),
        toAccountNumber: '999999999951',
        amount: { value: '1000', currency: 'EUR' },
      });

    expect(res.status).toBe(401);
    expect(store.balance('w1')).toBe(0n);
  });
});

describe('POST /webhooks/psp: chargebacks', () => {
  const chargeback = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'cb_1',
    type: 'payment.charged_back',
    paymentId: 'evt_1',
    amount: { value: '500', currency: 'EUR' },
    ...over,
  });

  it('takes the money back from the wallet for a correctly signed chargeback', async () => {
    await deliver(event());

    const res = await deliver(chargeback());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'charged_back' });
    expect([store.balance('w1'), store.balance(pspAccountId('EUR'))]).toEqual([0n, 0n]);
  });
  it('answers 200 duplicate for a re-delivered chargeback and takes the money only once', async () => {
    await deliver(event());
    await deliver(event({ id: 'evt_2' }));
    await deliver(chargeback({ amount: { value: '100', currency: 'EUR' } }));

    const res = await deliver(chargeback({ amount: { value: '100', currency: 'EUR' } }));

    expect(res.body).toEqual({ status: 'duplicate' });
    expect(store.balance('w1')).toBe(900n);
  });
  it('does not act on an unsigned or wrongly signed chargeback', async () => {
    await deliver(event());

    const unsigned = await deliver(chargeback(), { header: null });
    const wrong = await deliver(chargeback(), { secret: 'another-secret-0123456789' });

    expect([unsigned.status, wrong.status]).toEqual([401, 401]);
    expect(store.balance('w1')).toBe(500n);
  });
  it('answers 404 for a payment it does not know yet, so the provider retries later', async () => {
    const res = await deliver(chargeback());

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'transfer_not_found' });
  });
  it('answers 422 for more than was paid, and moves nothing', async () => {
    await deliver(event());

    const res = await deliver(chargeback({ amount: { value: '501', currency: 'EUR' } }));

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'refund_too_large' });
    expect(store.balance('w1')).toBe(500n);
  });
  it('rejects a chargeback with a missing payment id or an extra field', async () => {
    await deliver(event());

    const missing = await deliver({ ...chargeback(), paymentId: undefined });
    const extra = await deliver(chargeback({ walletId: 'w1' }));

    expect([missing.status, extra.status]).toEqual([400, 400]);
    expect(store.balance('w1')).toBe(500n);
  });
  describe('what an operator can watch', () => {
    const metrics = (): string => app.get(MetricsRegistry).render();

    it('counts applied and repeated chargebacks apart', async () => {
      await deliver(event());
      await deliver(chargeback({ amount: { value: '100', currency: 'EUR' } }));
      await deliver(chargeback({ amount: { value: '100', currency: 'EUR' } }));

      expect(metrics()).toContain('chargebacks_total{outcome="applied"} 1');
      expect(metrics()).toContain('chargebacks_total{outcome="duplicate"} 1');
    });
    it('does not count a chargeback that was refused', async () => {
      await deliver(chargeback());

      expect(metrics()).not.toContain('chargebacks_total{');
    });
    it('raises an alarm counter only when a chargeback leaves the wallet below zero', async () => {
      await deliver(event());
      await deliver(chargeback({ amount: { value: '100', currency: 'EUR' } }));
      expect(metrics()).not.toContain('wallets_overdrawn_total{');

      store.seed(
        { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
        0n,
      );
      await http()
        .post('/transfers')
        .set('x-user-id', 'alice')
        .set('idempotency-key', 'spend')
        .send({
          fromAccountId: 'w1',
          toAccountNumber: '999999999951',
          amount: { value: '400', currency: 'EUR' },
        });
      await deliver(chargeback({ id: 'cb_2', amount: { value: '400', currency: 'EUR' } }));

      expect(metrics()).toContain('wallets_overdrawn_total 1');
    });
  });
  it('refuses event ids that could collide with the chargeback key space', async () => {
    const payment = await deliver(event({ id: 'chargeback:cb_1' }));
    const dispute = await deliver(chargeback({ id: 'chargeback:cb_1' }));

    expect([payment.status, dispute.status]).toEqual([400, 400]);
    expect(store.balance('w1')).toBe(0n);
  });
  it('acknowledges a chargeback for a top-up an operator already reversed, without moving money', async () => {
    await deliver(event());
    const history = await http().get('/accounts/w1/history').set('x-user-id', 'alice');
    const transferId = (history.body as { items: { transferId: string }[] }).items[0]?.transferId;
    const asked = await http()
      .post('/operator/reversal-requests')
      .set('x-user-id', 'ops-1')
      .set('x-roles', 'operator')
      .set('idempotency-key', 'rev-1')
      .send({ transferId, reason: 'disputed by the cardholder' });
    const approved = await http()
      .post(`/operator/reversal-requests/${(asked.body as { id: string }).id}/approve`)
      .set('x-user-id', 'ops-2')
      .set('x-roles', 'operator');
    expect([asked.status, approved.status]).toEqual([201, 200]);

    const res = await deliver(chargeback());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'already_reversed' });
    expect(store.balance('w1')).toBe(0n);
  });
  it('leaves a wallet that had spent the money negative, unable to pay until topped up', async () => {
    await deliver(event());
    store.seed(
      { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
      0n,
    );
    const pay = (key: string, cents: string): request.Test =>
      http()
        .post('/transfers')
        .set('x-user-id', 'alice')
        .set('idempotency-key', key)
        .send({
          fromAccountId: 'w1',
          toAccountNumber: '999999999951',
          amount: { value: cents, currency: 'EUR' },
        });
    expect((await pay('spend', '300')).status).toBe(201);

    await deliver(chargeback());

    expect(store.balance('w1')).toBe(-300n);
    const blocked = await pay('again', '1');
    expect(blocked.status).toBe(422);
    expect(blocked.body).toMatchObject({ code: 'insufficient_funds' });
  });
});
