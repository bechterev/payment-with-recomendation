import type { RiskFeatures } from './features.js';
import type { RiskParams } from './params.js';
import type { RiskBucket, RiskReason, RiskSnapshot } from './types.js';

/**
 * Bump when a rule, a weight or the way a score is made changes: assessments of different versions
 * stay side by side, and the version says which rules produced one.
 */
export const RULES_VERSION = '2026-12-v1';

interface Rule {
  readonly code: string;
  readonly weight: number;
  /** The evidence when the rule fires, nothing otherwise. */
  readonly check: (f: RiskFeatures, p: RiskParams) => RiskSnapshot | undefined;
}

const str = (value: bigint): string => value.toString();

const RULES: readonly Rule[] = [
  {
    // Many payments in a short time: a taken-over account, or a script.
    code: 'velocity_count',
    weight: 25,
    check: (f, p) =>
      f.countLastHour >= p.hourlyCount
        ? { countLastHour: f.countLastHour, threshold: p.hourlyCount }
        : undefined,
  },
  {
    code: 'velocity_amount',
    weight: 20,
    check: (f, p) =>
      f.sumLastDayMinor >= p.dailyAmountMinor
        ? { sumLastDayMinor: str(f.sumLastDayMinor), thresholdMinor: str(p.dailyAmountMinor) }
        : undefined,
  },
  {
    // A first payment to someone, and a large one.
    code: 'new_payee_large',
    weight: 30,
    check: (f, p) =>
      f.newPayee && f.amountMinor >= p.largeAmountMinor
        ? { amountMinor: str(f.amountMinor), thresholdMinor: str(p.largeAmountMinor) }
        : undefined,
  },
  {
    // Far above what this user usually sends.
    code: 'amount_outlier',
    weight: 25,
    check: (f, p) =>
      f.medianPriorMinor !== undefined && f.amountVsMedian >= p.outlierRatio
        ? {
            amountMinor: str(f.amountMinor),
            medianMinor: str(f.medianPriorMinor),
            ratio: f.amountVsMedian,
            threshold: p.outlierRatio,
          }
        : undefined,
  },
  {
    // Money from a card, and straight out again: what a chargeback would leave unrecoverable.
    code: 'top_up_cash_out',
    weight: 35,
    check: (f, p) =>
      f.topUpsLastDayMinor >= p.minTopUpMinor && f.cashOutPercent >= p.cashOutPercent
        ? {
            topUpsLastDayMinor: str(f.topUpsLastDayMinor),
            sentLastDayMinor: str(f.sumLastDayMinor),
            percent: f.cashOutPercent,
            threshold: p.cashOutPercent,
          }
        : undefined,
  },
  {
    // One wallet paying many different accounts: a mule passing money on.
    code: 'fan_out',
    weight: 25,
    check: (f, p) =>
      f.payeesLastDay >= p.fanOut
        ? { payeesLastDay: f.payeesLastDay, threshold: p.fanOut }
        : undefined,
  },
  {
    // Many different senders paying one account: a mule collecting money.
    code: 'fan_in',
    weight: 20,
    check: (f, p) =>
      f.sendersLastDay >= p.fanIn
        ? { sendersLastDay: f.sendersLastDay, threshold: p.fanIn }
        : undefined,
  },
  {
    // Several payments just under the sender's limit: splitting to stay below it.
    code: 'structuring',
    weight: 30,
    check: (f, p) =>
      f.nearLimitCount >= p.nearLimitCount
        ? { nearLimitCount: f.nearLimitCount, threshold: p.nearLimitCount, kycLevel: f.kycLevel }
        : undefined,
  },
  {
    code: 'new_wallet_large',
    weight: 20,
    check: (f, p) =>
      f.walletAgeHours < p.newWalletHours && f.amountMinor >= p.largeAmountMinor
        ? {
            walletAgeHours: f.walletAgeHours,
            amountMinor: str(f.amountMinor),
            thresholdMinor: str(p.largeAmountMinor),
          }
        : undefined,
  },
  {
    // A large sum sent back to whoever sent it in the last day: layering.
    code: 'round_trip',
    weight: 20,
    check: (f, p) =>
      f.roundTripSourceMinor >= p.largeAmountMinor && f.roundTripPercent >= 80
        ? { receivedMinor: str(f.roundTripSourceMinor), percentReturned: f.roundTripPercent }
        : undefined,
  },
];

export interface Evaluation {
  readonly score: number;
  readonly bucket: RiskBucket;
  readonly reasons: readonly RiskReason[];
}

/** Pure: the weights of the rules that fired, added up and capped at 100. */
export const evaluate = (features: RiskFeatures, params: RiskParams): Evaluation => {
  const reasons: RiskReason[] = [];
  for (const rule of RULES) {
    const evidence = rule.check(features, params);
    if (evidence !== undefined) reasons.push({ code: rule.code, weight: rule.weight, evidence });
  }
  const score = Math.min(
    100,
    reasons.reduce((sum, r) => sum + r.weight, 0),
  );
  const bucket: RiskBucket =
    score >= params.highFrom ? 'high' : score >= params.mediumFrom ? 'medium' : 'low';
  return { score, bucket, reasons };
};

/** Every feature as plain values, for storage: money becomes a decimal string, a missing value is left out. */
export const snapshotOf = (features: RiskFeatures): RiskSnapshot =>
  Object.fromEntries(
    Object.entries(features).flatMap(([key, value]): [string, string | number | boolean][] =>
      value === undefined
        ? []
        : [
            [
              key,
              typeof value === 'bigint' ? value.toString() : (value as string | number | boolean),
            ],
          ],
    ),
  );
