import type { Server } from 'node:http';
import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { signatureHeader } from '../psp-signature.js';
import { InMemoryStore } from '../testing/in-memory.js';
import { persistence, TEST_KYC_SECRET, TEST_PSP_SECRET } from '../testing/test-module.js';
import { CLOCK } from '../tokens.js';
import { TransfersModule } from '../transfers.module.js';

const NOW = 1_700_000_000;
const iso = (offsetSeconds: number): string => new Date((NOW + offsetSeconds) * 1000).toISOString();
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest's options type extends a class that only has plain fields
const appOptions: NestApplicationOptions = { rawBody: true };
let app: INestApplication;
let store: InMemoryStore;

const http = (): request.Agent => request(app.getHttpServer() as Server);
const event = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'kyc_1',
  userId: 'alice',
  level: 'basic',
  occurredAt: iso(-10),
  ...over,
});
const deliver = (
  payload: unknown,
  opts: { secret?: string; at?: number; header?: string | null } = {},
): request.Test => {
  const raw = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const header =
    opts.header === undefined
      ? signatureHeader(opts.secret ?? TEST_KYC_SECRET, opts.at ?? NOW, raw)
      : opts.header;
  const req = http().post('/webhooks/kyc').set('content-type', 'application/json');
  return (header === null ? req : req.set('x-kyc-signature', header)).send(raw.toString());
};
const level = async (userId = 'alice'): Promise<string> =>
  (await store.uow.run((tx) => tx.kyc.get(userId)))?.level ?? 'none';

const start = async (enabled = true): Promise<void> => {
  store = new InMemoryStore();
  const ref = await Test.createTestingModule({
    imports: [TransfersModule, persistence(store, { kycWebhook: enabled })],
  })
    .overrideProvider(CLOCK)
    .useValue({ now: () => new Date(NOW * 1000) })
    .compile();
  app = ref.createNestApplication(appOptions);
  app.useLogger(false);
  await app.init();
};
afterEach(async () => {
  await app.close();
});

describe('POST /webhooks/kyc', () => {
  it('sets the level for a correctly signed event', async () => {
    await start();

    const res = await deliver(event());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'applied' });
    expect(await level()).toBe('basic');
  });
  it('answers 200 stale for a re-delivered event', async () => {
    await start();
    await deliver(event());

    const res = await deliver(event());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'stale' });
  });
  it('refuses a missing, malformed or wrong signature without touching anything', async () => {
    await start();

    expect((await deliver(event(), { header: null })).status).toBe(401);
    expect((await deliver(event(), { header: 'nonsense' })).status).toBe(401);
    expect((await deliver(event(), { secret: 'another-secret-0123456789' })).status).toBe(401);
    expect((await deliver(event(), { secret: TEST_PSP_SECRET })).status).toBe(401);
    expect(await level()).toBe('none');
  });
  it('refuses an old signature (replay)', async () => {
    await start();

    expect((await deliver(event(), { at: NOW - 301 })).status).toBe(401);
    expect((await deliver(event(), { at: NOW - 300 })).status).toBe(200);
  });
  it('refuses events that do not match the schema', async () => {
    await start();

    for (const bad of [
      event({ level: 'gold' }),
      event({ userId: 'system:psp' }),
      event({ occurredAt: 'yesterday' }),
      event({ id: undefined }),
      { ...event(), extra: 1 },
      '{not json',
    ]) {
      expect((await deliver(bad)).status).toBe(400);
    }
    expect(await level()).toBe('none');
  });
  it('refuses an event from the future, which would pin the level', async () => {
    await start();

    expect((await deliver(event({ occurredAt: iso(61) }))).status).toBe(400);
    expect((await deliver(event({ occurredAt: iso(60) }))).status).toBe(200);
  });
  it('does not exist without a configured secret', async () => {
    await start(false);

    expect((await deliver(event())).status).toBe(404);
  });
});
