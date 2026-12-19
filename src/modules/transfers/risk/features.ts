import type { KycLevel, TransferRecord } from '../ports.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How many of the user's earlier payments set their "usual" amount. */
const MEDIAN_WINDOW = 30;
const MEDIAN_MIN = 5;

/** What the rules look at. Everything is computed from data that existed when the payment was made. */
export interface RiskFeatures {
  readonly amountMinor: bigint;
  readonly walletAgeHours: number;
  /** How old the recipient's wallet is, in whole hours. */
  readonly payeeWalletAgeHours: number;
  /** Nobody in the fetched history was ever paid by this wallet at this account. */
  readonly newPayee: boolean;
  /** Payments by this wallet in the last hour, this one included. */
  readonly countLastHour: number;
  /** Sent in the last 24 hours, this payment included. */
  readonly sumLastDayMinor: bigint;
  readonly payeesLastDay: number;
  /** How many earlier payments the "usual" amount rests on (at most 30). */
  readonly priorCount: number;
  /** The median earlier payment; missing until there are 5. */
  readonly medianPriorMinor: bigint | undefined;
  /** This payment divided by the median, rounded down; 0 while there is no median. */
  readonly amountVsMedian: number;
  readonly topUpsLastDayMinor: bigint;
  /** What was sent in 24 hours as a percent of what was topped up (capped at 10000). */
  readonly cashOutPercent: number;
  /** Different senders that paid the recipient in 24 hours, this one included. */
  readonly sendersLastDay: number;
  /** Payments in 24 hours within 10% under the per-payment limit. */
  readonly nearLimitCount: number;
  /** What the recipient sent this wallet in the last 24 hours (the latest such payment), or 0. */
  readonly roundTripSourceMinor: bigint;
  /** This payment as a percent of that (capped at 10000). */
  readonly roundTripPercent: number;
  /**
   * What other wallets paid the recipient in the last 24 hours, before this payment. Top-ups from the
   * provider are not counted: money that comes from a card is not money passing through.
   */
  readonly payeeInflowLastDayMinor: bigint;
  /**
   * How much of that the recipient sent on afterwards. Money is matched in time: a payment out only counts
   * against what had come in before it, so spending an old balance and then being paid counts for nothing.
   */
  readonly payeeRelayedLastDayMinor: bigint;
  /** The second as a percent of the first; 0 when nothing came in. */
  readonly payeePassThroughPercent: number;
  /** False when the recipient's last day could not be read in full: the three values above are then 0. */
  readonly payeeHistoryComplete: boolean;
  readonly kycLevel: KycLevel;
}

export interface FeatureInput {
  readonly transfer: TransferRecord;
  readonly walletCreatedAt: Date;
  readonly payeeWalletCreatedAt: Date;
  /** The payer wallet's transfers, newest first. */
  readonly payerHistory: readonly TransferRecord[];
  /** The recipient wallet's transfers, newest first. */
  readonly recipientHistory: readonly TransferRecord[];
  /** Whether `recipientHistory` reaches back past the payment's last 24 hours. */
  readonly recipientHistoryComplete: boolean;
  /** The provider's account for this currency: what comes from it is a top-up. */
  readonly pspAccountId: string;
  readonly kycLevel: KycLevel;
  /** The sender's per-payment limit at their level, if there is one. */
  readonly perTransferLimitMinor: bigint | undefined;
}

const cap = (value: bigint): number => Number(value > 10_000n ? 10_000n : value);

const median = (amounts: readonly bigint[]): bigint | undefined => {
  if (amounts.length < MEDIAN_MIN) return undefined;
  const sorted = [...amounts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[Math.floor(sorted.length / 2)];
};

/** Pure: the same input always gives the same features. Time is the payment's own, never "now". */
export const computeFeatures = (input: FeatureInput): RiskFeatures => {
  const { transfer } = input;
  const at = transfer.createdAt.getTime();
  const amount = transfer.amount.amount;
  const payer = transfer.fromAccountId;
  const payee = transfer.toAccountId;
  // Earlier ordinary payments only: not the payment itself, nothing later, no refunds or chargebacks.
  const earlier = (r: TransferRecord): boolean =>
    (r.kind ?? 'payment') === 'payment' && r.id !== transfer.id && r.createdAt.getTime() <= at;
  const within = (r: TransferRecord, spanMs: number): boolean =>
    at - r.createdAt.getTime() <= spanMs;

  const prior = input.payerHistory.filter(earlier);
  const outgoing = prior.filter((r) => r.fromAccountId === payer);
  const outLastDay = outgoing.filter((r) => within(r, DAY_MS));
  const sentLastDay = outLastDay.reduce((sum, r) => sum + r.amount.amount, amount);
  const amountsLastDay = [amount, ...outLastDay.map((r) => r.amount.amount)];

  const usual = outgoing.slice(0, MEDIAN_WINDOW).map((r) => r.amount.amount);
  const usualMedian = median(usual);

  const topUps = prior
    .filter(
      (r) => r.fromAccountId === input.pspAccountId && r.toAccountId === payer && within(r, DAY_MS),
    )
    .reduce((sum, r) => sum + r.amount.amount, 0n);

  const senders = new Set([payer]);
  for (const r of input.recipientHistory.filter(earlier)) {
    if (r.toAccountId === payee && r.fromAccountId !== input.pspAccountId && within(r, DAY_MS)) {
      senders.add(r.fromAccountId);
    }
  }

  // What came into the recipient and how much of it went out again, in the order it happened.
  let inflow = 0n;
  let relayed = 0n;
  let held = 0n;
  if (input.recipientHistoryComplete) {
    // Oldest first; payments of the same moment keep the order they were made in.
    const flow = input.recipientHistory
      .filter((r) => earlier(r) && within(r, DAY_MS))
      .reverse()
      .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
    for (const r of flow) {
      if (r.toAccountId === payee && r.fromAccountId !== input.pspAccountId) {
        inflow += r.amount.amount;
        held += r.amount.amount;
      } else if (r.fromAccountId === payee) {
        const moved = held < r.amount.amount ? held : r.amount.amount;
        held -= moved;
        relayed += moved;
      }
    }
  }

  const limit = input.perTransferLimitMinor;
  const nearLimit =
    limit === undefined
      ? 0
      : amountsLastDay.filter((a) => a * 100n >= limit * 90n && a <= limit).length;

  const returned = prior.find((r) => r.fromAccountId === payee && within(r, DAY_MS));
  const returnedMinor = returned?.amount.amount ?? 0n;

  return {
    amountMinor: amount,
    walletAgeHours: Math.max(0, Math.floor((at - input.walletCreatedAt.getTime()) / HOUR_MS)),
    payeeWalletAgeHours: Math.max(
      0,
      Math.floor((at - input.payeeWalletCreatedAt.getTime()) / HOUR_MS),
    ),
    newPayee: !outgoing.some((r) => r.toAccountId === payee),
    countLastHour: outgoing.filter((r) => within(r, HOUR_MS)).length + 1,
    sumLastDayMinor: sentLastDay,
    payeesLastDay: new Set([payee, ...outLastDay.map((r) => r.toAccountId)]).size,
    priorCount: usual.length,
    medianPriorMinor: usualMedian,
    amountVsMedian: usualMedian === undefined ? 0 : Number(amount / usualMedian),
    topUpsLastDayMinor: topUps,
    cashOutPercent: topUps === 0n ? 0 : cap((sentLastDay * 100n) / topUps),
    sendersLastDay: senders.size,
    nearLimitCount: nearLimit,
    roundTripSourceMinor: returnedMinor,
    roundTripPercent: returnedMinor === 0n ? 0 : cap((amount * 100n) / returnedMinor),
    payeeInflowLastDayMinor: inflow,
    payeeRelayedLastDayMinor: relayed,
    payeePassThroughPercent: inflow === 0n ? 0 : Number((relayed * 100n) / inflow),
    payeeHistoryComplete: input.recipientHistoryComplete,
    kycLevel: input.kycLevel,
  };
};
