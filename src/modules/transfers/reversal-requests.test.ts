import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { money } from '../../shared/money.js';
import { ReversalRequestService } from './reversal-requests.js';
import { RefundService } from './adjustments.js';
import {
  IdempotencyConflictError,
  NotReversibleError,
  ReversalAlreadyRequestedError,
  ReversalRequestDecidedError,
  ReversalRequestNotFoundError,
  SameOperatorError,
  TransferNotFoundError,
} from './errors.js';
import type { AccountRecord } from './ports.js';
import { InMemoryStore } from './testing/in-memory.js';
import { TransferService } from './transfer-service.js';

const wallet = (id: string, ownerId: string): AccountRecord => ({
  id,
  ownerId,
  kind: 'wallet',
  currency: 'EUR',
});
const alice = wallet('acc-alice', 'alice');
const bob = wallet('acc-bob', 'bob');
const now = { value: Date.parse('2026-01-01T00:00:00.000Z') };
const clock: Clock = { now: () => new Date(now.value) };

let store: InMemoryStore;
let transfers: TransferService;
let refunds: RefundService;
let requests: ReversalRequestService;
let keys = 0;

/** alice pays bob 400: alice 600, bob 400 afterwards. */
const pay = async (): Promise<string> =>
  (
    await transfers.execute({
      ownerId: 'alice',
      idempotencyKey: `pay-${String((keys += 1))}`,
      fromAccountId: alice.id,
      toAccountId: bob.id,
      amount: money(400n, 'EUR'),
    })
  ).transfer.id;
const request = (
  transferId: string,
  over: { operatorId?: string; key?: string; reason?: string } = {},
): ReturnType<ReversalRequestService['request']> =>
  requests.request({
    operatorId: over.operatorId ?? 'ops-1',
    idempotencyKey: over.key ?? `req-${String((keys += 1))}`,
    transferId,
    reason: over.reason ?? 'duplicate payment',
  });
const approve = (
  requestId: string,
  operatorId = 'ops-2',
): ReturnType<ReversalRequestService['approve']> => requests.approve({ operatorId, requestId });

beforeEach(() => {
  now.value = Date.parse('2026-01-01T00:00:00.000Z');
  store = new InMemoryStore();
  store.seed(alice, 1000n);
  store.seed(bob, 0n);
  let n = 0;
  const deps = { uow: store.uow, clock, newId: () => `id-${String((n += 1))}` };
  transfers = new TransferService(deps);
  refunds = new RefundService(deps);
  requests = new ReversalRequestService(deps);
});

describe('asking for a reversal', () => {
  it('records a pending request and moves no money', async () => {
    const original = await pay();

    const { request: created, replayed } = await request(original);

    expect(replayed).toBe(false);
    expect(created).toMatchObject({
      transferId: original,
      reason: 'duplicate payment',
      requestedBy: 'ops-1',
      status: 'pending',
      createdAt: new Date(now.value),
    });
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([600n, 400n]);
    expect(store.transferRecord(original)?.status).toBe('completed');
  });
  it('replays the same request for the same key and refuses the key with another request', async () => {
    const original = await pay();
    const first = await request(original, { key: 'k' });

    const again = await request(original, { key: 'k' });

    expect(again.replayed).toBe(true);
    expect(again.request.id).toBe(first.request.id);
    await expect(request(original, { key: 'k', reason: 'other' })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
  });
  it('refuses a second request for a payment that already has a pending one', async () => {
    const original = await pay();
    await request(original);

    await expect(request(original, { operatorId: 'ops-3' })).rejects.toBeInstanceOf(
      ReversalAlreadyRequestedError,
    );
  });
  it('allows a new request after the earlier one was rejected', async () => {
    const original = await pay();
    const first = await request(original);
    await requests.reject({ operatorId: 'ops-2', requestId: first.request.id });

    await expect(request(original)).resolves.toMatchObject({ replayed: false });
  });
  it('answers "not found" for an unknown payment', async () => {
    await expect(request('nope')).rejects.toBeInstanceOf(TransferNotFoundError);
  });
  it('refuses early what could never be reversed: a payment with a refund', async () => {
    const original = await pay();
    await refunds.execute({
      ownerId: 'bob',
      idempotencyKey: 'refund-1',
      transferId: original,
      amount: money(100n, 'EUR'),
    });

    await expect(request(original)).rejects.toBeInstanceOf(NotReversibleError);
  });
});

describe('approving a reversal', () => {
  it('lets a different operator approve: the money goes back and the request records both', async () => {
    const original = await pay();
    const { request: created } = await request(original);
    now.value += 60_000;

    const { request: decided, transfer, replayed } = await approve(created.id, 'ops-2');

    expect(replayed).toBe(false);
    expect(decided).toMatchObject({
      status: 'approved',
      requestedBy: 'ops-1',
      decidedBy: 'ops-2',
      decidedAt: new Date(now.value),
      reversalTransferId: transfer.id,
    });
    expect(transfer).toMatchObject({
      kind: 'reversal',
      relatedTransferId: original,
      ownerId: 'ops-2',
      reason: 'duplicate payment',
      amount: money(400n, 'EUR'),
    });
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([1000n, 0n]);
    expect(store.transferRecord(original)?.status).toBe('reversed');
  });
  it('refuses the operator who asked for it, and moves nothing', async () => {
    const original = await pay();
    const { request: created } = await request(original);

    await expect(approve(created.id, 'ops-1')).rejects.toBeInstanceOf(SameOperatorError);
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([600n, 400n]);
    expect((await requests.list('pending')).map((r) => r.id)).toEqual([created.id]);
  });
  it('replays an approval for the same operator without a second reversal', async () => {
    const original = await pay();
    const { request: created } = await request(original);
    const first = await approve(created.id);

    const again = await approve(created.id);

    expect(again.replayed).toBe(true);
    expect(again.transfer.id).toBe(first.transfer.id);
    expect(store.transferCount()).toBe(2); // the payment and its one reversal
    expect(store.balance(alice.id)).toBe(1000n);
  });
  it('refuses another operator after it was decided', async () => {
    const original = await pay();
    const { request: created } = await request(original);
    await approve(created.id, 'ops-2');

    await expect(approve(created.id, 'ops-3')).rejects.toBeInstanceOf(ReversalRequestDecidedError);
  });
  it('answers "not found" for an unknown request', async () => {
    await expect(approve('nope')).rejects.toBeInstanceOf(ReversalRequestNotFoundError);
  });
  it('leaves the request pending when the reversal can no longer be done', async () => {
    const original = await pay();
    const { request: created } = await request(original);
    await refunds.execute({
      ownerId: 'bob',
      idempotencyKey: 'refund-1',
      transferId: original,
      amount: money(100n, 'EUR'),
    });

    await expect(approve(created.id)).rejects.toBeInstanceOf(NotReversibleError);

    expect((await requests.list('pending')).map((r) => r.id)).toEqual([created.id]);
    expect([store.balance(alice.id), store.balance(bob.id)]).toEqual([700n, 300n]);
  });
  it('lets only one of two operators who race to approve do the reversal', async () => {
    const original = await pay();
    const { request: created } = await request(original);

    const results = await Promise.allSettled([
      approve(created.id, 'ops-2'),
      approve(created.id, 'ops-3'),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(store.balance(alice.id)).toBe(1000n);
    expect(store.transferCount()).toBe(2);
  });
});

describe('rejecting a request', () => {
  it('closes it with a note and moves no money; any operator may withdraw their own request', async () => {
    const original = await pay();
    const { request: created } = await request(original);

    const rejected = await requests.reject({
      operatorId: 'ops-1',
      requestId: created.id,
      note: 'asked by mistake',
    });

    expect(rejected).toMatchObject({
      status: 'rejected',
      decidedBy: 'ops-1',
      note: 'asked by mistake',
    });
    expect(store.balance(alice.id)).toBe(600n);
    await expect(approve(created.id)).rejects.toBeInstanceOf(ReversalRequestDecidedError);
  });
  it('refuses to reject what was already decided', async () => {
    const original = await pay();
    const { request: created } = await request(original);
    await approve(created.id);

    await expect(
      requests.reject({ operatorId: 'ops-3', requestId: created.id }),
    ).rejects.toBeInstanceOf(ReversalRequestDecidedError);
  });
});

describe('listing', () => {
  it('shows requests newest first, optionally by status', async () => {
    const a = await pay();
    const b = await pay();
    const first = await request(a);
    now.value += 1000;
    const second = await request(b);
    await requests.reject({ operatorId: 'ops-2', requestId: first.request.id });

    expect((await requests.list(undefined)).map((r) => r.id)).toEqual([
      second.request.id,
      first.request.id,
    ]);
    expect((await requests.list('pending')).map((r) => r.id)).toEqual([second.request.id]);
    expect((await requests.list('rejected')).map((r) => r.id)).toEqual([first.request.id]);
  });
});
