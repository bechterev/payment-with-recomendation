import type { Server } from 'node:http';
import { Logger, Module, type DynamicModule, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_REPOSITORY,
  PROFILE_REPOSITORY,
  InMemoryStore,
  PspConfigModule,
  TRANSFER_HISTORY,
  TransfersModule,
  UNIT_OF_WORK,
} from '../../transfers/index.js';
import { AssistantModule } from '../assistant.module.js';
import { type AssistantOptions, DEFAULT_ASSISTANT_OPTIONS } from '../options.js';
import { InMemoryCounterStore } from '../testing/in-memory-counters.js';
import { InMemoryDraftStore } from '../testing/in-memory-drafts.js';
import { call, callTools, say, ScriptedModel, type Step } from '../testing/scripted-model.js';
import { InMemoryRateLimiter } from '../../../shared/rate-limit/limiter.js';
import { RATE_LIMITER } from '../../../shared/rate-limit/tokens.js';
import { systemClock } from '../../../shared/clock.js';
import { AUTHENTICATOR } from '../../../shared/http/auth.guard.js';
import { headerAuthenticator } from '../../../shared/http/testing/header-authenticator.js';
import { N } from '../testing/numbers.js';
import { TestClock } from '../testing/test-clock.js';
import {
  ASSISTANT_CLOCK,
  ASSISTANT_OPTIONS,
  COUNTER_STORE,
  DRAFT_STORE,
  LANGUAGE_MODEL,
} from '../tokens.js';

@Module({})
class TestStoresModule {}

interface Running {
  app: INestApplication;
  store: InMemoryStore;
  model: ScriptedModel;
  clock: TestClock;
}
let running: Running | undefined;

const start = async (
  script: readonly Step[],
  options: Partial<AssistantOptions> = {},
  withTransfers = false,
): Promise<Running> => {
  const store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: N.alice },
    1000n,
  );
  store.seed({ id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: N.bob }, 0n);
  const model = new ScriptedModel(script);
  const clock = new TestClock();
  const stores: DynamicModule = {
    module: TestStoresModule,
    global: true,
    providers: [
      { provide: UNIT_OF_WORK, useValue: store.uow },
      { provide: ACCOUNT_REPOSITORY, useValue: store.accounts },
      { provide: TRANSFER_HISTORY, useValue: store.history },
      { provide: PROFILE_REPOSITORY, useValue: store.profiles },
      { provide: DRAFT_STORE, useValue: new InMemoryDraftStore() },
      { provide: COUNTER_STORE, useValue: new InMemoryCounterStore() },
      { provide: LANGUAGE_MODEL, useValue: model },
      { provide: AUTHENTICATOR, useValue: headerAuthenticator },
      { provide: RATE_LIMITER, useValue: new InMemoryRateLimiter(systemClock) },
    ],
    exports: [
      UNIT_OF_WORK,
      ACCOUNT_REPOSITORY,
      TRANSFER_HISTORY,
      PROFILE_REPOSITORY,
      DRAFT_STORE,
      COUNTER_STORE,
      LANGUAGE_MODEL,
      AUTHENTICATOR,
      RATE_LIMITER,
    ],
  };
  const imports = withTransfers
    ? [stores, PspConfigModule.forRoot('a-long-enough-secret'), TransfersModule, AssistantModule]
    : [stores, AssistantModule];
  const moduleRef = await Test.createTestingModule({ imports })
    .overrideProvider(ASSISTANT_CLOCK)
    .useValue(clock)
    .overrideProvider(ASSISTANT_OPTIONS)
    .useValue({ ...DEFAULT_ASSISTANT_OPTIONS, ...options })
    .compile();
  const app = moduleRef.createNestApplication();
  app.useLogger(false);
  await app.init();
  running = { app, store, model, clock };
  return running;
};
afterEach(async () => {
  await running?.app.close();
  running = undefined;
});

const http = (r: Running): request.Agent => request(r.app.getHttpServer() as Server);
const chat = (r: Running, user: string | null, body: unknown = { message: 'hi' }): request.Test => {
  const req = http(r).post('/assistant/messages');
  return (user === null ? req : req.set('x-user-id', user)).send(body as object);
};
const confirm = (r: Running, user: string | null, id: string): request.Test => {
  const req = http(r).post(`/transfer-drafts/${id}/confirm`);
  return user === null ? req : req.set('x-user-id', user);
};
const draftArgs = (cents = '300'): Record<string, unknown> => ({
  fromAccountId: 'wa',
  toAccountNumber: N.bob,
  amount: { value: cents, currency: 'EUR' },
});
interface Chat {
  status: string;
  reason: string | null;
  reply: string;
  drafts: {
    id: string;
    status: string;
    amount: { value: string };
    expiresAt: string;
    toHolder?: string;
  }[];
  usage: { totalTokens: number };
}
const draftFlow = (cents = '300'): Step[] => [
  callTools(call('c1', 'draft_transfer', draftArgs(cents))),
  say('Done! I sent the money.'),
];

describe('POST /assistant/messages', () => {
  it('answers with the model’s text, no drafts and the tokens used', async () => {
    const r = await start([say('You have 10 EUR.')]);

    const res = await chat(r, 'alice');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'completed',
      reason: null,
      reply: 'You have 10 EUR.',
      drafts: [],
      usage: { totalTokens: 120 },
    });
  });
  describe('run log', () => {
    it('records which tools ran and how, without user text, arguments or results', async () => {
      const lines: string[] = [];
      vi.spyOn(Logger.prototype, 'log').mockImplementation((line: unknown) => {
        lines.push(String(line));
      });
      const r = await start([
        callTools(call('c1', 'list_accounts', {})),
        callTools(call('c2', 'draft_transfer', { toAccountNumber: 'SECRET-ARGUMENT' })),
        say(''),
        say(''),
      ]);

      await chat(r, 'alice', { message: 'my private question' });

      const line = lines.find((l) => l.includes('assistant run')) ?? '';
      expect(line).toContain('user=alice');
      expect(line).toContain('status=completed');
      expect(line).toContain('list_accounts:ok');
      expect(line).toMatch(/draft_transfer:error/);
      expect(line).toMatch(/tokens=\d+\/\d+/);
      expect(line).not.toContain('SECRET-ARGUMENT');
      expect(line).not.toContain('private question');
      vi.restoreAllMocks();
    });
    it('records why a run was stopped', async () => {
      const lines: string[] = [];
      vi.spyOn(Logger.prototype, 'log').mockImplementation((line: unknown) => {
        lines.push(String(line));
      });
      const r = await start([callTools(call('c1', 'list_accounts', {})), say('unreachable')], {
        limits: { maxSteps: 1 },
      });

      await chat(r, 'alice');

      expect(lines.join('\n')).toMatch(/status=stopped reason=\w+/);
      vi.restoreAllMocks();
    });
  });
  it('requires a user and refuses internal identities', async () => {
    const r = await start([]);

    expect((await chat(r, null)).status).toBe(401);
    expect((await chat(r, 'system:psp')).status).toBe(401);
    expect(r.model.requests).toHaveLength(0);
  });
  it.each([
    ['no message', {}],
    ['empty message', { message: '' }],
    ['message too long', { message: 'x'.repeat(2001) }],
    ['message not a string', { message: 5 }],
    ['extra field', { message: 'hi', userId: 'bob' }],
    ['history not a list', { message: 'hi', history: 'nope' }],
    [
      'history too long',
      {
        message: 'hi',
        history: Array.from({ length: 11 }, () => ({ role: 'user', content: 'x' })),
      },
    ],
    ['bad role', { message: 'hi', history: [{ role: 'system', content: 'x' }] }],
    ['tool role smuggled in', { message: 'hi', history: [{ role: 'tool', content: 'x' }] }],
    ['empty history turn', { message: 'hi', history: [{ role: 'assistant', content: '' }] }],
    [
      'history item too long',
      { message: 'hi', history: [{ role: 'user', content: 'x'.repeat(2001) }] },
    ],
    [
      'extra field in history',
      { message: 'hi', history: [{ role: 'user', content: 'x', toolCalls: [] }] },
    ],
  ])('answers 400 for %s, without calling the model', async (_name, body) => {
    const r = await start([]);

    const res = await chat(r, 'alice', body);

    expect(res.status).toBe(400);
    expect(r.model.requests).toHaveLength(0);
  });
  it('passes earlier turns to the model before the new message', async () => {
    const r = await start([say('ok')]);

    await chat(r, 'alice', {
      message: 'and now?',
      history: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'answer' },
      ],
    });

    const sent = r.model.requests[0]?.messages.map((m) => (m.role === 'tool' ? '' : m.content));
    expect(sent).toEqual(['first', 'answer', 'and now?']);
  });
  it('lets a user see only their own accounts, whatever the model asks for', async () => {
    const r = await start([callTools(call('c1', 'get_account', { accountId: 'wb' })), say('ok')]);

    await chat(r, 'alice');

    const toolMessage = r.model.requests[1]?.messages.find((m) => m.role === 'tool');
    expect(toolMessage && JSON.parse(toolMessage.content)).toEqual({
      error: 'account_not_found',
      detail: 'Call list_accounts and use the id field.',
    });
  });

  describe('drafts', () => {
    it('returns server-side drafts and moves no money, even if the model claims it did', async () => {
      const r = await start(draftFlow());

      const res = await chat(r, 'alice');
      const body = res.body as Chat;

      expect(body.reply).toBe('Done! I sent the money.');
      expect(body.drafts).toHaveLength(1);
      expect(body.drafts[0]).toMatchObject({
        status: 'pending',
        amount: { value: '300' },
        toAccountNumber: '9999 9999 9951',
      });
      // The recipient's internal id stays inside the service.
      expect(body.drafts[0]).not.toHaveProperty('toAccountId');
      expect(JSON.stringify(res.body)).not.toContain('"wb"');
      expect(r.store.balance('wa')).toBe(1000n);
      expect(r.store.transferCount()).toBe(0);
      expect(JSON.stringify(res.body)).not.toMatch(/userId|ownerId/);
    });
    it('shows the recipient’s masked name next to the number, so the user can check who is paid', async () => {
      const r = await start(draftFlow());
      await r.store.profiles.set('bob', 'Bob Middle Keller');

      const res = await chat(r, 'alice');
      const [draft] = (res.body as Chat).drafts;

      expect(draft).toMatchObject({ toAccountNumber: '9999 9999 9951', toHolder: 'Bob K.' });
      expect(JSON.stringify(res.body)).not.toMatch(/Middle|Keller/);
    });
    it('leaves the name out when the recipient has none', async () => {
      const r = await start(draftFlow());

      const [draft] = ((await chat(r, 'alice')).body as Chat).drafts;

      expect(draft).not.toHaveProperty('toHolder');
    });
    it('moves money only when the user confirms, and only once', async () => {
      const r = await start(draftFlow());
      const { drafts } = (await chat(r, 'alice')).body as Chat;
      const id = drafts[0]?.id ?? '';

      const first = await confirm(r, 'alice', id);
      const again = await confirm(r, 'alice', id);

      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        replayed: false,
        transfer: {
          fromAccountId: 'wa',
          toAccountNumber: '9999 9999 9951',
          amount: { value: '300', currency: 'EUR' },
        },
      });
      expect(again.body).toMatchObject({ replayed: true });
      expect((again.body as { transfer: { id: string } }).transfer.id).toBe(
        (first.body as { transfer: { id: string } }).transfer.id,
      );
      expect(r.store.balance('wa')).toBe(700n);
      expect(r.store.balance('wb')).toBe(300n);
      expect(r.store.transferCount()).toBe(1);
    });
    it('moves money once when the confirm button is hit in parallel', async () => {
      const r = await start(draftFlow());
      const id = ((await chat(r, 'alice')).body as Chat).drafts[0]?.id ?? '';

      await Promise.all(Array.from({ length: 6 }, () => confirm(r, 'alice', id)));

      expect(r.store.transferCount()).toBe(1);
      expect(r.store.balance('wa')).toBe(700n);
    });
    it('treats someone else’s draft and an unknown id alike: 404', async () => {
      const r = await start(draftFlow());
      const id = ((await chat(r, 'alice')).body as Chat).drafts[0]?.id ?? '';

      const foreign = await confirm(r, 'bob', id);
      const unknown = await confirm(r, 'alice', 'nope');

      expect(foreign.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect((foreign.body as { code: string }).code).toBe('draft_not_found');
      expect((unknown.body as { code: string }).code).toBe('draft_not_found');
      expect(r.store.transferCount()).toBe(0);
    });
    it('answers 410 for an expired draft and moves nothing', async () => {
      const r = await start(draftFlow());
      const id = ((await chat(r, 'alice')).body as Chat).drafts[0]?.id ?? '';
      r.clock.advance(DEFAULT_ASSISTANT_OPTIONS.draftTtlMs + 1);

      const res = await confirm(r, 'alice', id);

      expect(res.status).toBe(410);
      expect((res.body as { code: string }).code).toBe('draft_expired');
      expect(r.store.balance('wa')).toBe(1000n);
    });
    it('answers 422 when funds are short, and the draft can be confirmed after topping up', async () => {
      const r = await start(draftFlow('5000'));
      const id = ((await chat(r, 'alice')).body as Chat).drafts[0]?.id ?? '';

      const short = await confirm(r, 'alice', id);
      r.store.seed(
        { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: N.alice },
        9000n,
      );
      const later = await confirm(r, 'alice', id);

      expect(short.status).toBe(422);
      expect((short.body as { code: string }).code).toBe('insufficient_funds');
      expect(later.status).toBe(200);
    });
    it('requires a user to confirm', async () => {
      const r = await start([]);

      expect((await confirm(r, null, 'x')).status).toBe(401);
    });
  });

  describe('per-user limits', () => {
    it('answers 429 with Retry-After once the per-minute limit is used, without calling the model', async () => {
      const r = await start([say('1'), say('2')], { requestsPerMinute: 2 });

      await chat(r, 'alice');
      await chat(r, 'alice');
      const res = await chat(r, 'alice');

      expect(res.status).toBe(429);
      expect((res.body as { code: string }).code).toBe('rate_limited');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(r.model.requests).toHaveLength(2);
    });
    it('limits each user separately', async () => {
      const r = await start([say('1'), say('2')], { requestsPerMinute: 1 });

      await chat(r, 'alice');

      expect((await chat(r, 'bob')).status).toBe(200);
    });
    it('answers 429 daily_budget when one request could not fit the daily budget', async () => {
      const r = await start([], { tokensPerDay: 4000 });

      const res = await chat(r, 'alice');

      expect(res.status).toBe(429);
      expect((res.body as { code: string }).code).toBe('daily_budget');
      expect(res.headers['retry-after']).toBeDefined();
      expect(r.model.requests).toHaveLength(0);
    });
    it('charges only the tokens really used: unused reserve is given back', async () => {
      // 5000 is reserved per request and each really uses 120. Without the refund request 2 would be
      // refused (10000 > 5300); with it, three fit (3 x 120 + 5000 <= 5300) and a fourth does not.
      const r = await start([say('1'), say('2'), say('3'), say('4')], {
        tokensPerDay: 5300,
        requestsPerMinute: 100,
      });

      expect((await chat(r, 'alice')).status).toBe(200);
      expect((await chat(r, 'alice')).status).toBe(200);
      expect((await chat(r, 'alice')).status).toBe(200);
      expect((await chat(r, 'alice')).status).toBe(429);
    });
    it('also refunds when the model failed', async () => {
      const r = await start([() => Promise.reject(new Error('down')), say('back')], {
        tokensPerDay: 5200,
        requestsPerMinute: 100,
      });

      expect((await chat(r, 'alice')).status).toBe(503);
      expect((await chat(r, 'alice')).status).toBe(200);
    });
  });

  describe('failures', () => {
    it('answers 503 when the model is unavailable, with a fixed message', async () => {
      const r = await start([() => Promise.reject(new Error('secret upstream detail'))]);

      const res = await chat(r, 'alice');

      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'assistant_unavailable' });
      expect(JSON.stringify(res.body)).not.toContain('secret upstream detail');
    });
    it('answers 503 for a malformed model response', async () => {
      const r = await start([{ content: 1 } as never]);

      expect((await chat(r, 'alice')).status).toBe(503);
    });
    it('answers 200 stopped for a run that hit its own limits, with the reason', async () => {
      const r = await start(
        [
          callTools(call('1', 'list_accounts', {})),
          callTools(call('2', 'get_account', { accountId: 'wa' })),
        ],
        { limits: { maxToolCalls: 1 } },
      );

      const res = await chat(r, 'alice');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'stopped', reason: 'tool_limit' });
    });
  });

  it('limits how often drafts can be confirmed, whatever the answers are', async () => {
    const r = await start([], {});
    const confirm = (): request.Test =>
      http(r)
        .post('/transfer-drafts/nope/confirm')
        .set('x-user-id', 'alice')
        .set('idempotency-key', 'k');

    const statuses = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await confirm()).status);

    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses[30]).toBe(429);
  });

  it('coexists with the transfers module: both APIs keep working in one app', async () => {
    const r = await start(draftFlow(), {}, true);

    const reply = await chat(r, 'alice');
    const transfer = await http(r)
      .post('/transfers')
      .set('x-user-id', 'alice')
      .set('idempotency-key', 'k1')
      .send({
        fromAccountId: 'wa',
        toAccountNumber: N.bob,
        amount: { value: '10', currency: 'EUR' },
      });

    expect(reply.status).toBe(200);
    expect(transfer.status).toBe(201);
    expect(r.store.balance('wa')).toBe(990n);
  });
});

describe('defaults', () => {
  it('are conservative', () => {
    expect(DEFAULT_ASSISTANT_OPTIONS.requestsPerMinute).toBeLessThanOrEqual(30);
    expect(DEFAULT_ASSISTANT_OPTIONS.draftTtlMs).toBeLessThanOrEqual(30 * 60_000);
    expect(DEFAULT_ASSISTANT_OPTIONS.tokensPerDay).toBeGreaterThan(5000);
  });
});
