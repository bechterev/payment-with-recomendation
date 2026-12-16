import { beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import {
  AccountNotFoundError,
  AccountService,
  HistoryService,
  InMemoryStore,
  TransferService,
  type TransferRecord,
} from '../../transfers/index.js';
import { DraftService, type Draft } from '../drafts.js';
import { InvalidDraftError } from '../errors.js';
import { InMemoryDraftStore } from '../testing/in-memory-drafts.js';
import { N } from '../testing/numbers.js';
import { TestClock } from '../testing/test-clock.js';
import { buildTools } from './build-tools.js';
import type { Tool, ToolContext, ToolOutcome } from './tool.js';

const DAY = 86_400_000;
let store: InMemoryStore;
let clock: TestClock;
let tools: Tool[];
let ctx: ToolContext;
let n: number;

const find = (name: string): Tool => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};
const run = (name: string, args: unknown, over: Partial<ToolContext> = {}): Promise<ToolOutcome> =>
  find(name).invoke({ ...ctx, ...over }, args);
const ok = async (name: string, args: unknown): Promise<Record<string, unknown>> => {
  const outcome = await run(name, args);
  if (!outcome.ok) throw new Error(`expected ok, got ${outcome.code}: ${outcome.detail}`);
  return outcome.output as Record<string, unknown>;
};
const transfer = (
  id: string,
  from: string,
  to: string,
  ageMs: number,
  cents: bigint,
): TransferRecord => ({
  id,
  ownerId: 'x',
  fromAccountId: from,
  toAccountId: to,
  amount: money(cents, 'EUR'),
  status: 'completed',
  createdAt: new Date(clock.now().getTime() - ageMs),
});

const build = (maxScan?: number): Tool[] => {
  const newId = (): string => `id-${String((n += 1))}`;
  const accounts = new AccountService({ accounts: store.accounts, clock, newId });
  return buildTools({
    accounts,
    history: new HistoryService({ accounts: store.accounts, history: store.history }),
    drafts: new DraftService({
      store: new InMemoryDraftStore(),
      accounts,
      recipients: store.accounts,
      profiles: store.profiles,
      transfers: new TransferService({ uow: store.uow, clock, newId }),
      clock,
      newId,
      ttlMs: 600_000,
    }),
    clock,
    ...(maxScan === undefined ? {} : { maxScan }),
  });
};

beforeEach(() => {
  n = 0;
  clock = new TestClock();
  store = new InMemoryStore();
  store.seed(
    { id: 'wa', ownerId: 'alice', kind: 'wallet', currency: 'EUR', number: N.alice },
    1000n,
  );
  store.seed(
    { id: 'wu', ownerId: 'alice', kind: 'wallet', currency: 'USD', number: N.aliceUsd },
    5n,
  );
  store.seed({ id: 'wb', ownerId: 'bob', kind: 'wallet', currency: 'EUR', number: N.bob }, 777n);
  tools = build();
  ctx = { userId: 'alice', signal: new AbortController().signal, drafts: [] };
});

describe('draft_transfer tells the model how to write an amount', () => {
  const schemaText = (): string =>
    JSON.stringify(tools.find((t) => t.name === 'draft_transfer')?.inputJsonSchema ?? {});

  it('explains minor units with an example, in the schema the model sees', () => {
    expect(schemaText()).toMatch(/Minor units/);
    expect(schemaText()).toMatch(/5\.00 EUR = 500/);
  });
  it('warns the model not to invent the recipient and asks for the account number', () => {
    expect(schemaText()).toMatch(/Never guess/);
    expect(schemaText()).toMatch(/account number/);
  });
});

describe('tool registry', () => {
  it('exposes exactly the intended tools, and only one of them can prepare (not execute) a transfer', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([
      'draft_transfer',
      'get_account',
      'list_accounts',
      'list_history',
      'spending_summary',
    ]);
    expect(tools.filter((t) => t.effect === 'draft').map((t) => t.name)).toEqual([
      'draft_transfer',
    ]);
  });
  it('has a strict object schema and a description for every tool', () => {
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputJsonSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });
  it('never lets the model name the user: no identity field in any schema', () => {
    const text = JSON.stringify(tools.map((t) => t.inputJsonSchema)).toLowerCase();
    for (const forbidden of ['userid', 'ownerid', '"user"', '"owner"']) {
      expect(text).not.toContain(forbidden);
    }
  });
  it.each(['list_accounts', 'get_account', 'list_history', 'spending_summary', 'draft_transfer'])(
    '%s rejects unknown fields such as userId',
    async (name) => {
      const base: Record<string, unknown> = {
        list_accounts: {},
        get_account: { accountId: 'wa' },
        list_history: { accountId: 'wa' },
        spending_summary: { accountId: 'wa', days: 7 },
        draft_transfer: {
          fromAccountId: 'wa',
          toAccountId: 'wb',
          amount: { value: '5', currency: 'EUR' },
        },
      };
      const outcome = await run(name, { ...(base[name] as object), userId: 'bob' });

      expect(outcome).toMatchObject({ ok: false, code: 'invalid_arguments' });
    },
  );
});

describe('list_accounts / get_account', () => {
  it('lists only the caller’s accounts, with balances as strings and no owner', async () => {
    const out = await ok('list_accounts', {});
    const accounts = out['accounts'] as { id: string; balance: { value: string } }[];

    expect(accounts.map((a) => a.id).sort()).toEqual(['wa', 'wu']);
    expect(accounts.find((a) => a.id === 'wa')?.balance).toEqual({
      value: '1000',
      currency: 'EUR',
    });
    expect(JSON.stringify(out)).not.toMatch(/alice|bob|ownerId/);
  });
  it('shows the user’s own public numbers, so “what is my account number?” can be answered', async () => {
    const out = await ok('list_accounts', {});
    const accounts = out['accounts'] as { id: string; number?: string }[];

    expect(accounts.find((a) => a.id === 'wa')?.number).toBe('1000 0000 0093');
    expect(accounts.find((a) => a.id === 'wu')?.number).toBe('2000 0000 0088');
    expect(JSON.stringify(out)).not.toContain(N.bob);
  });
  it('returns an own account and refuses someone else’s', async () => {
    expect(await ok('get_account', { accountId: 'wa' })).toMatchObject({ id: 'wa' });
    await expect(run('get_account', { accountId: 'wb' })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    await expect(run('get_account', { accountId: 'nope' })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });
});

describe('list_history', () => {
  beforeEach(() => {
    for (let i = 1; i <= 25; i += 1) {
      store.seedTransfer(transfer(`t${String(i).padStart(2, '0')}`, 'wa', 'wb', i * 1000, 1n));
    }
    store.seedTransfer(transfer('other', 'wb', 'wb2', 10, 1n));
  });

  it('returns the newest 5 by default, newest first, own account only', async () => {
    const items = (await ok('list_history', { accountId: 'wa' }))['items'] as {
      transferId: string;
    }[];

    expect(items).toHaveLength(5);
    expect(items[0]?.transferId).toBe('t01');
  });
  it('caps the page at 10 and rejects larger or non-positive limits', async () => {
    expect(
      ((await ok('list_history', { accountId: 'wa', limit: 10 }))['items'] as unknown[]).length,
    ).toBe(10);
    for (const limit of [11, 0, -1, 1.5, '5']) {
      expect(await run('list_history', { accountId: 'wa', limit })).toMatchObject({ ok: false });
    }
  });
  it('refuses a foreign account', async () => {
    await expect(run('list_history', { accountId: 'wb' })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });
});

describe('spending_summary (computed by the server, not by the model)', () => {
  beforeEach(() => {
    store.seedTransfer(transfer('out1', 'wa', 'wb', 1 * DAY, 100n));
    store.seedTransfer(transfer('out2', 'wa', 'wb', 3 * DAY, 250n));
    store.seedTransfer(transfer('in1', 'wb', 'wa', 2 * DAY, 40n));
    store.seedTransfer(transfer('old', 'wa', 'wb', 20 * DAY, 9999n));
    store.seedTransfer(transfer('edge', 'wa', 'wb', 7 * DAY, 1n));
    store.seedTransfer(transfer('past-edge', 'wa', 'wb', 7 * DAY + 1, 5000n));
  });

  it('sums money out and in over the window; the exact window edge is included', async () => {
    const out = await ok('spending_summary', { accountId: 'wa', days: 7 });

    expect(out).toMatchObject({
      currency: 'EUR',
      days: 7,
      totalOut: '351',
      outCount: 3,
      totalIn: '40',
      inCount: 1,
      truncated: false,
    });
  });
  it('counts payments only: refunds, reversals and chargebacks are corrections, not spending', async () => {
    store.seedTransfer({ ...transfer('cb', 'wa', 'psp-EUR', 1 * DAY, 777n), kind: 'chargeback' });
    store.seedTransfer({ ...transfer('rf', 'wa', 'wb', 1 * DAY, 333n), kind: 'refund' });
    store.seedTransfer({ ...transfer('rv', 'wb', 'wa', 1 * DAY, 222n), kind: 'reversal' });

    const out = await ok('spending_summary', { accountId: 'wa', days: 7 });

    expect(out).toMatchObject({ totalOut: '351', outCount: 3, totalIn: '40', inCount: 1 });
  });
  it('uses a longer window when asked', async () => {
    const out = await ok('spending_summary', { accountId: 'wa', days: 30 });

    expect(out).toMatchObject({ totalOut: String(100 + 250 + 9999 + 1 + 5000) });
  });
  it('says so when the scan limit cut the answer short', async () => {
    tools = build(2);

    const out = await ok('spending_summary', { accountId: 'wa', days: 30 });

    expect(out).toMatchObject({ truncated: true, outCount: 1, inCount: 1 });
  });
  it('is not truncated when the window holds exactly the scan limit', async () => {
    tools = build(4);

    expect(await ok('spending_summary', { accountId: 'wa', days: 7 })).toMatchObject({
      truncated: false,
      outCount: 3,
      inCount: 1,
    });
  });
  it.each([0, 91, -3, 1.5, '7'])('rejects days=%s', async (days) => {
    expect(await run('spending_summary', { accountId: 'wa', days })).toMatchObject({ ok: false });
  });
  it('refuses a foreign account', async () => {
    await expect(run('spending_summary', { accountId: 'wb', days: 7 })).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });
});

describe('draft_transfer', () => {
  const args = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    fromAccountId: 'wa',
    toAccountNumber: N.bob,
    amount: { value: '300', currency: 'EUR' },
    ...over,
  });

  it('prepares a draft for the user and moves no money', async () => {
    const out = await ok('draft_transfer', args());

    expect(out).toMatchObject({
      status: 'awaiting_user_confirmation',
      insufficientFunds: false,
      recipientAccountNumber: '9999 9999 9951',
    });
    expect(JSON.stringify(out)).not.toContain('wb');
    expect(ctx.drafts).toHaveLength(1);
    expect(ctx.drafts[0]).toMatchObject({
      userId: 'alice',
      amount: money(300n, 'EUR'),
    } satisfies Partial<Draft>);
    expect(out['draftId']).toBe(ctx.drafts[0]?.id);
    expect(store.balance('wa')).toBe(1000n);
    expect(store.transferCount()).toBe(0);
  });
  it('tells the model who the recipient is, by masked name, when there is one', async () => {
    await store.profiles.set('bob', 'Bob Keller');

    const out = await ok('draft_transfer', args());

    expect(out).toMatchObject({ recipientName: 'Bob K.' });
  });
  it('says nothing about a name when the recipient has none', async () => {
    expect(await ok('draft_transfer', args())).not.toHaveProperty('recipientName');
  });
  it('flags a draft the balance cannot cover', async () => {
    expect(
      await ok('draft_transfer', args({ amount: { value: '5000', currency: 'EUR' } })),
    ).toMatchObject({
      insufficientFunds: true,
    });
  });
  it.each([
    ['zero', { value: '0', currency: 'EUR' }],
    ['negative', { value: '-5', currency: 'EUR' }],
    ['decimal', { value: '1.5', currency: 'EUR' }],
    ['padded', { value: ' 5', currency: 'EUR' }],
    ['number, not string', { value: 5, currency: 'EUR' }],
    ['too long', { value: '1'.repeat(19), currency: 'EUR' }],
    ['unknown currency', { value: '5', currency: 'GBP' }],
    ['extra field', { value: '5', currency: 'EUR', extra: 1 }],
  ])('rejects an amount that is %s', async (_name, amount) => {
    expect(await run('draft_transfer', args({ amount }))).toMatchObject({
      ok: false,
      code: 'invalid_arguments',
    });
    expect(ctx.drafts).toHaveLength(0);
  });
  it('takes the recipient by public number, typed any usual way', async () => {
    await run('draft_transfer', args({ toAccountNumber: '9999 9999 9951' }));
    await run('draft_transfer', args({ toAccountNumber: '9999-9999-9951' }));

    expect(ctx.drafts.map((d) => d.toAccountId)).toEqual(['wb', 'wb']);
  });
  it('does not accept an internal account id as the recipient', async () => {
    await expect(run('draft_transfer', args({ toAccountNumber: 'wb' }))).rejects.toBeInstanceOf(
      InvalidDraftError,
    );
    expect(ctx.drafts).toHaveLength(0);
  });
  it('refuses a mistyped number and a number nobody has', async () => {
    await expect(
      run('draft_transfer', args({ toAccountNumber: N.bobTypo })),
    ).rejects.toBeInstanceOf(InvalidDraftError);
    await expect(run('draft_transfer', args({ toAccountNumber: N.nobody }))).rejects.toBeInstanceOf(
      InvalidDraftError,
    );
  });
  it('rejects the old toAccountId argument', async () => {
    expect(
      await run('draft_transfer', {
        fromAccountId: 'wa',
        toAccountId: 'wb',
        amount: { value: '300', currency: 'EUR' },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });
  it('refuses to draft from someone else’s account', async () => {
    await expect(run('draft_transfer', args({ fromAccountId: 'wb' }))).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
    expect(ctx.drafts).toHaveLength(0);
  });
});
