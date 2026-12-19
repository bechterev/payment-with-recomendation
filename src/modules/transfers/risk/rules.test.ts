import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RiskFeatures } from './features.js';
import { DEFAULT_RISK_PARAMS, type RiskParams } from './params.js';
import {
  evaluate,
  isRulesVersion,
  PRIMARY_RULES_VERSION,
  RULES_VERSIONS,
  snapshotOf,
} from './rules.js';

/** Nothing unusual: no rule fires. */
const calm: RiskFeatures = {
  amountMinor: 1_000n,
  walletAgeHours: 500,
  payeeWalletAgeHours: 500,
  newPayee: false,
  countLastHour: 1,
  sumLastDayMinor: 1_000n,
  payeesLastDay: 1,
  priorCount: 10,
  medianPriorMinor: 1_000n,
  amountVsMedian: 1,
  topUpsLastDayMinor: 0n,
  cashOutPercent: 0,
  sendersLastDay: 1,
  nearLimitCount: 0,
  roundTripSourceMinor: 0n,
  roundTripPercent: 0,
  payeeInflowLastDayMinor: 0n,
  payeeRelayedLastDayMinor: 0n,
  payeePassThroughPercent: 0,
  payeeHistoryComplete: true,
  kycLevel: 'basic',
};
const params: RiskParams = DEFAULT_RISK_PARAMS;
const codes = (f: Partial<RiskFeatures>, p: RiskParams = params): string[] =>
  evaluate({ ...calm, ...f }, p, '2026-12-v3').reasons.map((r) => r.code);

describe('evaluate', () => {
  it('puts the recipient rule in v2 only: a wallet opened a day ago is new, one of 72 hours is not', () => {
    const fresh = { ...calm, payeeWalletAgeHours: 71 };

    expect(evaluate(fresh, params, '2026-12-v2').reasons).toEqual([
      {
        code: 'new_payee_wallet',
        weight: 15,
        evidence: { payeeWalletAgeHours: 71, threshold: 72 },
      },
    ]);
    expect(evaluate(fresh, params, '2026-12-v1').reasons).toEqual([]);
    expect(evaluate({ ...calm, payeeWalletAgeHours: 72 }, params, '2026-12-v2').reasons).toEqual(
      [],
    );
  });
  it('uses the latest rules unless told otherwise', () => {
    expect(evaluate({ ...calm, payeeWalletAgeHours: 1 }, params).score).toBe(15);
  });
  it('lets the recipient rule add to others, so a large outlier to a fresh wallet becomes medium', () => {
    const f = { ...calm, payeeWalletAgeHours: 10, medianPriorMinor: 100n, amountVsMedian: 30 };

    expect(evaluate(f, params, '2026-12-v1').bucket).toBe('low');
    expect(evaluate(f, params, '2026-12-v2')).toMatchObject({ score: 40, bucket: 'medium' });
  });
  it('says nothing about an ordinary payment', () => {
    expect(evaluate(calm, params)).toEqual({ score: 0, bucket: 'low', reasons: [] });
  });
  it.each([
    ['velocity_count', { countLastHour: 5 }, { countLastHour: 4 }],
    ['velocity_amount', { sumLastDayMinor: 500_000n }, { sumLastDayMinor: 499_999n }],
    [
      'new_payee_large',
      { newPayee: true, amountMinor: 100_000n },
      { newPayee: true, amountMinor: 99_999n },
    ],
    [
      'new_payee_large',
      { newPayee: true, amountMinor: 100_000n },
      { newPayee: false, amountMinor: 100_000n },
    ],
    [
      'amount_outlier',
      { medianPriorMinor: 100n, amountVsMedian: 10 },
      { medianPriorMinor: 100n, amountVsMedian: 9 },
    ],
    [
      'amount_outlier',
      { medianPriorMinor: 100n, amountVsMedian: 10 },
      { medianPriorMinor: undefined, amountVsMedian: 10 },
    ],
    [
      'top_up_cash_out',
      { topUpsLastDayMinor: 20_000n, cashOutPercent: 80 },
      { topUpsLastDayMinor: 20_000n, cashOutPercent: 79 },
    ],
    [
      'top_up_cash_out',
      { topUpsLastDayMinor: 20_000n, cashOutPercent: 80 },
      { topUpsLastDayMinor: 19_999n, cashOutPercent: 80 },
    ],
    ['fan_out', { payeesLastDay: 5 }, { payeesLastDay: 4 }],
    ['fan_in', { sendersLastDay: 5 }, { sendersLastDay: 4 }],
    ['structuring', { nearLimitCount: 3 }, { nearLimitCount: 2 }],
    [
      'new_wallet_large',
      { walletAgeHours: 23, amountMinor: 100_000n },
      { walletAgeHours: 24, amountMinor: 100_000n },
    ],
    [
      'new_wallet_large',
      { walletAgeHours: 23, amountMinor: 100_000n },
      { walletAgeHours: 23, amountMinor: 99_999n },
    ],
    [
      'round_trip',
      { roundTripSourceMinor: 100_000n, roundTripPercent: 80 },
      { roundTripSourceMinor: 100_000n, roundTripPercent: 79 },
    ],
    [
      'round_trip',
      { roundTripSourceMinor: 100_000n, roundTripPercent: 80 },
      { roundTripSourceMinor: 99_999n, roundTripPercent: 80 },
    ],
    [
      'payee_pass_through',
      { payeeInflowLastDayMinor: 50_000n, payeePassThroughPercent: 60 },
      { payeeInflowLastDayMinor: 50_000n, payeePassThroughPercent: 59 },
    ],
    [
      'payee_pass_through',
      { payeeInflowLastDayMinor: 50_000n, payeePassThroughPercent: 100 },
      { payeeInflowLastDayMinor: 49_999n, payeePassThroughPercent: 100 },
    ],
  ] as const)('%s fires exactly at its threshold', (code, fires, quiet) => {
    expect(codes(fires)).toContain(code);
    expect(codes(quiet)).not.toContain(code);
  });
  it('puts the way-station rule in v3 only, with the numbers behind it', () => {
    const f = {
      ...calm,
      payeeInflowLastDayMinor: 100_000n,
      payeeRelayedLastDayMinor: 90_000n,
      payeePassThroughPercent: 90,
    };

    expect(evaluate(f, params, '2026-12-v3').reasons).toEqual([
      {
        code: 'payee_pass_through',
        weight: 25,
        evidence: {
          inflowLastDayMinor: '100000',
          relayedLastDayMinor: '90000',
          percent: 90,
          threshold: 60,
        },
      },
    ]);
    expect(evaluate(f, params, '2026-12-v2').reasons).toEqual([]);
    expect(evaluate(f, params, '2026-12-v1').reasons).toEqual([]);
  });
  it('gives v3 the very same answer as v2 whenever the recipient passes nothing through', () => {
    const count = fc.integer({ min: 0, max: 50 });
    const money = fc.bigInt({ min: 0n, max: 10_000_000n });
    const features = fc.record({
      amountMinor: money,
      walletAgeHours: fc.integer({ min: 0, max: 2_000 }),
      payeeWalletAgeHours: fc.integer({ min: 0, max: 2_000 }),
      newPayee: fc.boolean(),
      countLastHour: count,
      sumLastDayMinor: money,
      payeesLastDay: count,
      priorCount: count,
      medianPriorMinor: fc.option(money, { nil: undefined }),
      amountVsMedian: fc.integer({ min: 0, max: 100 }),
      topUpsLastDayMinor: money,
      cashOutPercent: fc.integer({ min: 0, max: 10_000 }),
      sendersLastDay: count,
      nearLimitCount: count,
      roundTripSourceMinor: money,
      roundTripPercent: fc.integer({ min: 0, max: 10_000 }),
      payeeInflowLastDayMinor: money,
      payeeRelayedLastDayMinor: money,
      payeePassThroughPercent: fc.constant(0),
      payeeHistoryComplete: fc.boolean(),
      kycLevel: fc.constantFrom('none', 'basic', 'full'),
    });

    fc.assert(
      fc.property(features, (f) => {
        expect(evaluate(f, params, '2026-12-v3')).toEqual(evaluate(f, params, '2026-12-v2'));
      }),
    );
  });
  it('uses the thresholds it is given', () => {
    const strict: RiskParams = { ...params, hourlyCount: 2, fanIn: 2 };

    expect(codes({ countLastHour: 2, sendersLastDay: 2 }, strict)).toEqual([
      'velocity_count',
      'fan_in',
    ]);
  });
  it('adds the weights of the rules that fired and puts the numbers behind each in the reason', () => {
    const result = evaluate({ ...calm, countLastHour: 7, payeesLastDay: 6 }, params);

    expect(result.score).toBe(50);
    expect(result.reasons).toEqual([
      { code: 'velocity_count', weight: 25, evidence: { countLastHour: 7, threshold: 5 } },
      { code: 'fan_out', weight: 25, evidence: { payeesLastDay: 6, threshold: 5 } },
    ]);
  });
  it('writes money in the evidence as decimal strings', () => {
    const result = evaluate({ ...calm, newPayee: true, amountMinor: 250_000n }, params);

    expect(result.reasons[0]?.evidence).toEqual({
      amountMinor: '250000',
      thresholdMinor: '100000',
    });
  });
  it('caps the score at 100', () => {
    const everything: Partial<RiskFeatures> = {
      countLastHour: 9,
      sumLastDayMinor: 900_000n,
      newPayee: true,
      amountMinor: 200_000n,
      medianPriorMinor: 100n,
      amountVsMedian: 2000,
      topUpsLastDayMinor: 900_000n,
      cashOutPercent: 100,
      payeesLastDay: 9,
      sendersLastDay: 9,
      nearLimitCount: 9,
      walletAgeHours: 1,
      roundTripSourceMinor: 200_000n,
      roundTripPercent: 100,
    };

    const result = evaluate({ ...calm, ...everything }, params);

    expect(result.reasons).toHaveLength(10);
    expect(result.score).toBe(100);
    expect(result.bucket).toBe('high');
  });
  it('puts a score exactly on the bucket boundaries: the medium and high thresholds are inclusive', () => {
    const f: RiskFeatures = { ...calm, countLastHour: 5 }; // one rule, weight 25

    expect(evaluate(f, { ...params, mediumFrom: 26, highFrom: 27 }).bucket).toBe('low');
    expect(evaluate(f, { ...params, mediumFrom: 25, highFrom: 26 }).bucket).toBe('medium');
    expect(evaluate(f, { ...params, mediumFrom: 24, highFrom: 26 }).bucket).toBe('medium');
    expect(evaluate(f, { ...params, mediumFrom: 24, highFrom: 25 }).bucket).toBe('high');
  });
  it('knows its versions, and the latest is one of them', () => {
    for (const v of RULES_VERSIONS) expect(v).toMatch(/^\d{4}-\d{2}-v\d+$/);
    expect(RULES_VERSIONS).toContain(PRIMARY_RULES_VERSION);
    expect(isRulesVersion('2026-12-v1')).toBe(true);
    expect(isRulesVersion('2026-12-v9')).toBe(false);
  });
});

describe('snapshotOf', () => {
  it('turns money into strings, keeps the rest, and leaves out what is missing', () => {
    const snapshot = snapshotOf({ ...calm, medianPriorMinor: undefined });

    expect(snapshot['amountMinor']).toBe('1000');
    expect(snapshot['newPayee']).toBe(false);
    expect(snapshot['kycLevel']).toBe('basic');
    expect(snapshot).not.toHaveProperty('medianPriorMinor');
    expect(Object.keys(snapshot)).toHaveLength(Object.keys(calm).length - 1);
  });
});
