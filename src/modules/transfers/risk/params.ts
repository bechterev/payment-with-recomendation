import { createHash } from 'node:crypto';
import { z } from 'zod';

/** What counts as "a lot". Money is in minor units and the same number applies to every currency. */
export interface RiskParams {
  /** A payment this large to someone new, or from a brand-new wallet, is notable. */
  readonly largeAmountMinor: bigint;
  /** Everything a user sends in 24 hours. */
  readonly dailyAmountMinor: bigint;
  /** Payments in one hour. */
  readonly hourlyCount: number;
  /** A payment this many times the user's usual (median) payment. */
  readonly outlierRatio: number;
  /** Top-ups in 24 hours that make "money in, money straight out" worth looking at. */
  readonly minTopUpMinor: bigint;
  /** Share of those top-ups sent out again, in percent. */
  readonly cashOutPercent: number;
  /** Different recipients in 24 hours. */
  readonly fanOut: number;
  /** Different senders to one recipient in 24 hours. */
  readonly fanIn: number;
  /** Payments within 10% under the sender's per-payment limit, in 24 hours. */
  readonly nearLimitCount: number;
  /** A wallet younger than this is "new". */
  readonly newWalletHours: number;
  /** A recipient's wallet younger than this is "new" (rules v2). */
  readonly newPayeeWalletHours: number;
  /** A recipient that received this much in 24 hours can be a way station (rules v3). */
  readonly passThroughMinor: bigint;
  /** ... if it sent on at least this share of it, in percent. */
  readonly passThroughPercent: number;
  /** Scores from here on are `medium` and `high`. */
  readonly mediumFrom: number;
  readonly highFrom: number;
}

export const DEFAULT_RISK_PARAMS: RiskParams = {
  largeAmountMinor: 100_000n,
  dailyAmountMinor: 500_000n,
  hourlyCount: 5,
  outlierRatio: 10,
  minTopUpMinor: 20_000n,
  cashOutPercent: 80,
  fanOut: 5,
  fanIn: 5,
  nearLimitCount: 3,
  newWalletHours: 24,
  newPayeeWalletHours: 72,
  passThroughMinor: 50_000n,
  passThroughPercent: 60,
  mediumFrom: 30,
  highFrom: 60,
};

const minor = z.string().regex(/^[1-9]\d{0,17}$/);
const count = z.number().int().min(1).max(10_000);
const paramsSchema = z
  .strictObject({
    largeAmount: minor,
    dailyAmount: minor,
    hourlyCount: count,
    outlierRatio: count,
    minTopUp: minor,
    cashOutPercent: z.number().int().min(1).max(100),
    fanOut: count,
    fanIn: count,
    nearLimitCount: count,
    newWalletHours: count,
    newPayeeWalletHours: count,
    passThrough: minor,
    passThroughPercent: z.number().int().min(1).max(100),
    mediumFrom: z.number().int().min(1).max(100),
    highFrom: z.number().int().min(1).max(100),
  })
  .partial();

/**
 * Reads `RISK_PARAMS`: JSON with any of the thresholds above (amounts as strings of minor units); what
 * is missing keeps its default. Unknown keys are refused so that a typo cannot go unnoticed.
 * Problems are added to `problems`, one text each.
 */
export const parseRiskParams = (json: string | undefined, problems: string[]): RiskParams => {
  if (json === undefined) return DEFAULT_RISK_PARAMS;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    problems.push('RISK_PARAMS: not valid JSON');
    return DEFAULT_RISK_PARAMS;
  }
  const parsed = paramsSchema.safeParse(raw);
  if (!parsed.success) {
    problems.push(
      ...parsed.error.issues.map((i) => `RISK_PARAMS.${i.path.join('.')}: ${i.message}`),
    );
    return DEFAULT_RISK_PARAMS;
  }
  const p = parsed.data;
  const params: RiskParams = {
    largeAmountMinor:
      p.largeAmount === undefined ? DEFAULT_RISK_PARAMS.largeAmountMinor : BigInt(p.largeAmount),
    dailyAmountMinor:
      p.dailyAmount === undefined ? DEFAULT_RISK_PARAMS.dailyAmountMinor : BigInt(p.dailyAmount),
    hourlyCount: p.hourlyCount ?? DEFAULT_RISK_PARAMS.hourlyCount,
    outlierRatio: p.outlierRatio ?? DEFAULT_RISK_PARAMS.outlierRatio,
    minTopUpMinor:
      p.minTopUp === undefined ? DEFAULT_RISK_PARAMS.minTopUpMinor : BigInt(p.minTopUp),
    cashOutPercent: p.cashOutPercent ?? DEFAULT_RISK_PARAMS.cashOutPercent,
    fanOut: p.fanOut ?? DEFAULT_RISK_PARAMS.fanOut,
    fanIn: p.fanIn ?? DEFAULT_RISK_PARAMS.fanIn,
    nearLimitCount: p.nearLimitCount ?? DEFAULT_RISK_PARAMS.nearLimitCount,
    newWalletHours: p.newWalletHours ?? DEFAULT_RISK_PARAMS.newWalletHours,
    newPayeeWalletHours: p.newPayeeWalletHours ?? DEFAULT_RISK_PARAMS.newPayeeWalletHours,
    passThroughMinor:
      p.passThrough === undefined ? DEFAULT_RISK_PARAMS.passThroughMinor : BigInt(p.passThrough),
    passThroughPercent: p.passThroughPercent ?? DEFAULT_RISK_PARAMS.passThroughPercent,
    mediumFrom: p.mediumFrom ?? DEFAULT_RISK_PARAMS.mediumFrom,
    highFrom: p.highFrom ?? DEFAULT_RISK_PARAMS.highFrom,
  };
  if (params.mediumFrom >= params.highFrom) {
    problems.push('RISK_PARAMS: mediumFrom must be below highFrom');
  }
  return params;
};

/** A short fingerprint of the thresholds, stored with every assessment. */
export const paramsHash = (params: RiskParams): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        (Object.entries(params) as [string, bigint | number][]).map(
          ([k, v]): [string, string | number] => [k, typeof v === 'bigint' ? v.toString() : v],
        ),
      ),
    )
    .digest('hex')
    .slice(0, 16);
