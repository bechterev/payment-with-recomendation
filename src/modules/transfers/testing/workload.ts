import { money } from '../../../shared/money.js';
import { InsufficientFundsError } from '../../ledger/index.js';
import type { ChargebackService, RefundService, ReversalService } from '../adjustments.js';
import {
  AlreadyReversedError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  TransferNotFoundError,
} from '../errors.js';
import type { TopUpService } from '../topup-service.js';
import type { TransferService } from '../transfer-service.js';

export const OPS = [
  'pay',
  'payAgain',
  'topUp',
  'topUpAgain',
  'refund',
  'reverse',
  'chargeback',
  'chargebackAgain',
] as const;
export type Op = (typeof OPS)[number];

export interface WorkloadServices {
  readonly transfers: TransferService;
  readonly refunds: RefundService;
  readonly reversals: ReversalService;
  readonly chargebacks: ChargebackService;
  readonly topUps: TopUpService;
}
export interface WorkloadWallet {
  readonly id: string;
  readonly ownerId: string;
}
export interface WorkloadOptions {
  readonly seed: number;
  readonly waves: number;
  readonly perWave: number;
  /** At least two EUR wallets. The provider account (`psp-EUR`) must exist. */
  readonly wallets: readonly WorkloadWallet[];
}
export interface WorkloadStats {
  readonly attempted: Record<Op, number>;
  /** Requests that completed, replays included. */
  readonly succeeded: Record<Op, number>;
  /** Requests answered from an earlier result (same key). */
  readonly replayed: number;
  /** Refusals that the rules call for (no funds, nothing left to refund, already reversed ...), by name. */
  readonly refused: Record<string, number>;
  /** Anything else: a crash, a timeout, a database error. Must stay empty. */
  readonly unexpected: string[];
}

/** A small seeded generator (mulberry32): the same seed gives the same run. */
const generator = (seed: number): (() => number) => {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
};

const REFUSALS: readonly (new (...args: never[]) => Error)[] = [
  InsufficientFundsError,
  RefundTooLargeError,
  NotRefundableError,
  NotReversibleError,
  AlreadyReversedError,
  TransferNotFoundError,
];

interface Payment {
  readonly id: string;
  readonly recipientOwner: string;
}
interface TopUp {
  readonly eventId: string;
  readonly cents: bigint;
}
interface Pending {
  readonly op: Op;
  readonly run: () => Promise<{ replayed: boolean; payment?: Payment; topUp?: TopUp }>;
}

/**
 * A mixed, concurrent workload on the money services: payments, replays of the same request,
 * provider top-ups delivered twice, refunds, reversals and chargebacks, in waves whose requests
 * all run at once. What it does is random but repeatable; what must hold afterwards is not, and is
 * checked by `auditLedger` (ADR 0032).
 */
export const runWorkload = async (
  services: WorkloadServices,
  options: WorkloadOptions,
): Promise<WorkloadStats> => {
  const random = generator(options.seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(random() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T | undefined => items[int(0, items.length - 1)];
  const zero = (): Record<Op, number> =>
    Object.fromEntries(OPS.map((o) => [o, 0])) as Record<Op, number>;
  const stats = {
    attempted: zero(),
    succeeded: zero(),
    replayed: 0,
    refused: {} as Record<string, number>,
    unexpected: [] as string[],
  };

  const payments: Payment[] = [];
  const topUps: TopUp[] = [];
  const chargebackIds: { eventId: string; paymentEventId: string; cents: bigint }[] = [];
  const payRequests: Parameters<TransferService['execute']>[0][] = [];
  let counter = 0;
  const next = (prefix: string): string => `${prefix}-${String((counter += 1))}`;
  const wallets = options.wallets;

  const pay = (): Pending => {
    const from = pick(wallets);
    const to = pick(wallets.filter((w) => w.id !== from?.id));
    if (from === undefined || to === undefined) throw new Error('the workload needs two wallets');
    const command = {
      ownerId: from.ownerId,
      idempotencyKey: next('pay'),
      fromAccountId: from.id,
      toAccountId: to.id,
      amount: money(BigInt(int(1, 400)), 'EUR'),
    };
    payRequests.push(command);
    return {
      op: 'pay',
      run: async () => {
        const r = await services.transfers.execute(command);
        return { replayed: r.replayed, payment: { id: r.transfer.id, recipientOwner: to.ownerId } };
      },
    };
  };
  const build = (op: Op): Pending | undefined => {
    switch (op) {
      case 'pay':
        return pay();
      case 'payAgain': {
        const command = pick(payRequests);
        return (
          command && {
            op,
            run: async () => ({ replayed: (await services.transfers.execute(command)).replayed }),
          }
        );
      }
      case 'topUp':
      case 'topUpAgain': {
        const known = op === 'topUpAgain' ? pick(topUps) : undefined;
        if (op === 'topUpAgain' && known === undefined) return undefined;
        const fresh = known === undefined ? pick(wallets) : undefined;
        if (known === undefined && fresh === undefined) return undefined;
        const event = known ?? { eventId: next('ev'), cents: BigInt(int(50, 600)) };
        // A re-delivered event names the wallet it first credited.
        const walletId = known === undefined ? fresh?.id : topUpWallets.get(known.eventId);
        if (walletId === undefined) return undefined;
        if (known === undefined) topUpWallets.set(event.eventId, walletId);
        return {
          op,
          run: async () => ({
            replayed: (
              await services.topUps.credit({
                id: event.eventId,
                walletId,
                amount: money(event.cents, 'EUR'),
              })
            ).replayed,
            topUp: event,
          }),
        };
      }
      case 'refund': {
        const payment = pick(payments);
        if (payment === undefined) return undefined;
        const partial = random() < 0.5 ? { amount: money(BigInt(int(1, 150)), 'EUR') } : {};
        return {
          op,
          run: async () => ({
            replayed: (
              await services.refunds.execute({
                ownerId: payment.recipientOwner,
                idempotencyKey: next('refund'),
                transferId: payment.id,
                ...partial,
              })
            ).replayed,
          }),
        };
      }
      case 'reverse': {
        const payment = pick(payments);
        if (payment === undefined) return undefined;
        return {
          op,
          run: async () => ({
            replayed: (
              await services.reversals.execute({
                operatorId: 'ops',
                idempotencyKey: next('reverse'),
                transferId: payment.id,
                reason: 'workload',
              })
            ).replayed,
          }),
        };
      }
      case 'chargeback':
      case 'chargebackAgain': {
        const again = op === 'chargebackAgain' ? pick(chargebackIds) : undefined;
        const topUp = again === undefined ? pick(topUps) : undefined;
        if (again === undefined && topUp === undefined) return undefined;
        const request =
          again ??
          (topUp && {
            eventId: next('cb'),
            paymentEventId: topUp.eventId,
            cents: BigInt(int(1, Number(topUp.cents))),
          });
        if (request === undefined) return undefined;
        if (again === undefined) chargebackIds.push(request);
        return {
          op,
          run: async () => ({
            replayed: (
              await services.chargebacks.execute({
                eventId: request.eventId,
                paymentEventId: request.paymentEventId,
                amount: money(request.cents, 'EUR'),
              })
            ).replayed,
          }),
        };
      }
    }
  };
  const topUpWallets = new Map<string, string>();

  for (let wave = 0; wave < options.waves; wave += 1) {
    const batch: Pending[] = [];
    while (batch.length < options.perWave) {
      const roll = random();
      const op: Op =
        roll < 0.34
          ? 'pay'
          : roll < 0.42
            ? 'payAgain'
            : roll < 0.58
              ? 'topUp'
              : roll < 0.64
                ? 'topUpAgain'
                : roll < 0.78
                  ? 'refund'
                  : roll < 0.86
                    ? 'reverse'
                    : roll < 0.95
                      ? 'chargeback'
                      : 'chargebackAgain';
      const pending = build(op);
      if (pending !== undefined) batch.push(pending);
    }
    for (const p of batch) stats.attempted[p.op] += 1;
    const settled = await Promise.allSettled(batch.map((p) => p.run()));
    settled.forEach((result, i) => {
      const op = batch[i]?.op;
      if (op === undefined) return;
      if (result.status === 'fulfilled') {
        stats.succeeded[op] += 1;
        if (result.value.replayed) stats.replayed += 1;
        if (result.value.payment !== undefined && !result.value.replayed) {
          payments.push(result.value.payment);
        }
        const topUp = result.value.topUp;
        if (topUp !== undefined && !topUps.some((t) => t.eventId === topUp.eventId)) {
          topUps.push(topUp);
        }
        return;
      }
      const error: unknown = result.reason;
      if (error instanceof Error && REFUSALS.some((R) => error instanceof R)) {
        stats.refused[error.constructor.name] = (stats.refused[error.constructor.name] ?? 0) + 1;
      } else {
        stats.unexpected.push(`${op}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }
  return stats;
};
