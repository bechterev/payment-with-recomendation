import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import type { TransferRecord } from '../ports.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence } from '../testing/test-module.js';
import { TransfersModule } from '../transfers.module.js';

let app: INestApplication;
let store: InMemoryStore;

const http = (): request.Agent => request(app.getHttpServer() as Server);
const get = (user: string | null, path: string): request.Test => {
  const req = http().get(path);
  return user === null ? req : req.set('x-user-id', user);
};
const transfer = (id: string, from: string, to: string, atMs: number): TransferRecord => ({
  id,
  ownerId: 'x',
  fromAccountId: from,
  toAccountId: to,
  amount: money(25n, 'EUR'),
  status: 'completed',
  createdAt: new Date(atMs),
});
interface Page {
  items: { transferId: string; direction: string }[];
  nextCursor: string | null;
}

beforeEach(async () => {
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: '100000000093' },
    100n,
  );
  store.seed(
    { id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: '999999999951' },
    0n,
  );
  store.seed({ id: 'psp', ownerId: 'system:psp', kind: 'external', currency: 'EUR' }, 0n);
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

describe('GET /accounts/:id/history', () => {
  it('returns items with string amounts and ISO dates, and no ownerId', async () => {
    store.seedTransfer(transfer('t1', 'wa', 'wb', 1_700_000_000_000));

    const res = await get('alice', '/accounts/wa/history');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          transferId: 't1',
          direction: 'out',
          counterpartyNumber: '9999 9999 9951',
          counterpartyKind: 'wallet',
          kind: 'payment',
          amount: { value: '25', currency: 'EUR' },
          status: 'completed',
          createdAt: '2023-11-14T22:13:20.000Z',
        },
      ],
      nextCursor: null,
    });
  });
  it('shows no number for a provider counterparty and never an internal id', async () => {
    store.seedTransfer(transfer('t1', 'psp', 'wa', 1000));

    const res = await get('alice', '/accounts/wa/history');
    const [item] = (res.body as { items: Record<string, unknown>[] }).items;

    expect(item).toMatchObject({ direction: 'in', counterpartyKind: 'external' });
    expect(item).not.toHaveProperty('counterpartyNumber');
    expect(JSON.stringify(res.body)).not.toMatch(/"psp"|"wb"/);
  });
  it('pages with the cursor and visits every transfer once', async () => {
    for (let i = 1; i <= 5; i += 1) store.seedTransfer(transfer(`t${String(i)}`, 'wa', 'wb', 1000));

    const seen: string[] = [];
    let path = '/accounts/wa/history?limit=2';
    for (let guard = 0; guard < 10; guard += 1) {
      const body = (await get('alice', path)).body as Page;
      seen.push(...body.items.map((i) => i.transferId));
      if (body.nextCursor === null) break;
      path = `/accounts/wa/history?limit=2&cursor=${body.nextCursor}`;
    }

    expect(seen).toEqual(['t5', 't4', 't3', 't2', 't1']);
  });
  it('defaults to 20 items and accepts up to 100', async () => {
    for (let i = 1; i <= 25; i += 1)
      store.seedTransfer(transfer(`t${String(i).padStart(2, '0')}`, 'wa', 'wb', i));

    expect(((await get('alice', '/accounts/wa/history')).body as Page).items).toHaveLength(20);
    expect((await get('alice', '/accounts/wa/history?limit=100')).status).toBe(200);
  });
  it('reflects real money movement for both sides', async () => {
    store.seed({ id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR' }, 100n);
    await http()
      .post('/transfers')
      .set('x-user-id', 'alice')
      .set('idempotency-key', 'k1')
      .send({
        fromAccountId: 'wa',
        toAccountNumber: '999999999951',
        amount: { value: '40', currency: 'EUR' },
      });

    const alice = (await get('alice', '/accounts/wa/history')).body as Page;
    const bob = (await get('bob', '/accounts/wb/history')).body as Page;

    expect(alice.items.map((i) => i.direction)).toEqual(['out']);
    expect(bob.items.map((i) => i.direction)).toEqual(['in']);
  });

  describe('input validation', () => {
    it.each([
      'limit=0',
      'limit=101',
      'limit=-1',
      'limit=abc',
      'limit=1.5',
      'cursor=garbage',
      'cursor=',
      'foo=bar',
    ])('answers 400 for ?%s', async (query) => {
      const res = await get('alice', `/accounts/wa/history?${query}`);

      expect(res.status).toBe(400);
    });
  });

  describe('access', () => {
    it('answers 401 without a user', async () => {
      expect((await get(null, '/accounts/wa/history')).status).toBe(401);
    });
    it('answers 404 for another user’s account and for an unknown id alike', async () => {
      store.seedTransfer(transfer('t1', 'wa', 'wb', 1000));
      const foreign = await get('bob', '/accounts/wa/history');
      const unknown = await get('bob', '/accounts/nope/history');

      expect(foreign.status).toBe(404);
      expect(unknown.status).toBe(404);
      // The message only echoes the id the caller sent; the code must not tell the two cases apart.
      expect((foreign.body as { code: string }).code).toBe('account_not_found');
      expect((unknown.body as { code: string }).code).toBe('account_not_found');
    });
  });
});
