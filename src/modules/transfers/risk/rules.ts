import type { RiskFeatures } from './features.js';
import type { RiskParams } from './params.js';
import type { RiskBucket, RiskReason, RiskSnapshot } from './types.js';

/**
 * A rule set never changes once it has produced assessments: a change is a new version, and
 * assessments of different versions stay side by side, so they can be compared on the same payments.
 */
export const RULES_VERSIONS = ['2026-12-v1', '2026-12-v2', '2026-12-v3'] as const;
export type RulesVersion = (typeof RULES_VERSIONS)[number];
/**
 * The rule set that decides what is counted in the metric and what goes to the review queue unless
 * `RISK_VERSIONS` says otherwise. A newer set runs beside it, and is made the primary one only after the
 * shadow data and the operators' verdicts have shown it to be better.
 */
export const PRIMARY_RULES_VERSION: RulesVersion = '2026-12-v2';
export const isRulesVersion = (value: string): value is RulesVersion =>
  RULES_VERSIONS.some((v) => v === value);

interface Rule {
  readonly code: string;
  readonly weight: number;
  /** The evidence when the rule fires, nothing otherwise. */
  readonly check: (f: RiskFeatures, p: RiskParams) => RiskSnapshot | undefined;
}

const str = (value: bigint): string => value.toString();

const V1_RULES: readonly Rule[] = [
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

/**
 * v2 adds what the recipient looks like: money going to a wallet that was opened a day or two ago is
 * how a taken-over account is emptied and how a mule is paid.
 */
const V2_RULES: readonly Rule[] = [
  ...V1_RULES,
  {
    code: 'new_payee_wallet',
    weight: 15,
    check: (f, p) =>
      f.payeeWalletAgeHours < p.newPayeeWalletHours
        ? { payeeWalletAgeHours: f.payeeWalletAgeHours, threshold: p.newPayeeWalletHours }
        : undefined,
  },
];

/**
 * v3 adds what the recipient does with money: an account that received a lot in the last day and has
 * already sent most of it on is a way station, not a place where money stays.
 */
const V3_RULES: readonly Rule[] = [
  ...V2_RULES,
  {
    code: 'payee_pass_through',
    weight: 25,
    check: (f, p) =>
      f.payeeInflowLastDayMinor >= p.passThroughMinor &&
      f.payeePassThroughPercent >= p.passThroughPercent
        ? {
            inflowLastDayMinor: str(f.payeeInflowLastDayMinor),
            relayedLastDayMinor: str(f.payeeRelayedLastDayMinor),
            percent: f.payeePassThroughPercent,
            threshold: p.passThroughPercent,
          }
        : undefined,
  },
];

const RULE_SETS: Readonly<Record<RulesVersion, readonly Rule[]>> = {
  '2026-12-v1': V1_RULES,
  '2026-12-v2': V2_RULES,
  '2026-12-v3': V3_RULES,
};

export interface Evaluation {
  readonly score: number;
  readonly bucket: RiskBucket;
  readonly reasons: readonly RiskReason[];
}

/** Pure: the weights of the rules that fired, added up and capped at 100. */
export const evaluate = (
  features: RiskFeatures,
  params: RiskParams,
  version: RulesVersion = PRIMARY_RULES_VERSION,
): Evaluation => {
  const reasons: RiskReason[] = [];
  for (const rule of RULE_SETS[version]) {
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
