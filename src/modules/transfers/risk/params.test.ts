import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_PARAMS, paramsHash, parseRiskParams } from './params.js';

const parse = (
  json: string | undefined,
): { params: ReturnType<typeof parseRiskParams>; problems: string[] } => {
  const problems: string[] = [];
  return { params: parseRiskParams(json, problems), problems };
};

describe('parseRiskParams', () => {
  it('uses the defaults when nothing is set', () => {
    expect(parse(undefined)).toEqual({ params: DEFAULT_RISK_PARAMS, problems: [] });
  });
  it('overrides only what is given', () => {
    const { params, problems } = parse(
      '{"largeAmount":"50000","dailyAmount":"250000","minTopUp":"10000","hourlyCount":3,"outlierRatio":8,"cashOutPercent":70,"fanOut":4,"fanIn":6,"nearLimitCount":2,"newWalletHours":48,"newPayeeWalletHours":96,"passThrough":"30000","passThroughPercent":70,"mediumFrom":20,"highFrom":50}',
    );

    expect(problems).toEqual([]);
    expect(params).toEqual({
      largeAmountMinor: 50_000n,
      dailyAmountMinor: 250_000n,
      minTopUpMinor: 10_000n,
      hourlyCount: 3,
      outlierRatio: 8,
      cashOutPercent: 70,
      fanOut: 4,
      fanIn: 6,
      nearLimitCount: 2,
      newWalletHours: 48,
      newPayeeWalletHours: 96,
      passThroughMinor: 30_000n,
      passThroughPercent: 70,
      mediumFrom: 20,
      highFrom: 50,
    });
    expect(parse('{"fanIn":9}').params).toEqual({ ...DEFAULT_RISK_PARAMS, fanIn: 9 });
  });
  it.each([
    ['not json', /not valid JSON/],
    ['{"typo":1}', /typo|Unrecognized/],
    ['{"largeAmount":"0"}', /largeAmount/],
    ['{"largeAmount":5}', /largeAmount/],
    ['{"hourlyCount":0}', /hourlyCount/],
    ['{"hourlyCount":1.5}', /hourlyCount/],
    ['{"cashOutPercent":101}', /cashOutPercent/],
    ['{"passThroughPercent":0}', /passThroughPercent/],
    ['{"passThrough":"0"}', /passThrough/],
    ['{"mediumFrom":60,"highFrom":60}', /mediumFrom must be below highFrom/],
    ['{"mediumFrom":70}', /mediumFrom must be below highFrom/],
  ])('refuses %s', (json, message) => {
    const { problems } = parse(json);

    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(';')).toMatch(message);
    expect(problems.join(';')).toMatch(/RISK_PARAMS/);
  });
  it('falls back to the defaults after a problem, so the caller can still report them all', () => {
    expect(parse('{"hourlyCount":0}').params).toEqual(DEFAULT_RISK_PARAMS);
  });
});

describe('paramsHash', () => {
  it('is stable, short, and changes with any threshold', () => {
    const base = paramsHash(DEFAULT_RISK_PARAMS);

    expect(paramsHash({ ...DEFAULT_RISK_PARAMS })).toBe(base);
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    expect(paramsHash({ ...DEFAULT_RISK_PARAMS, fanIn: 6 })).not.toBe(base);
    expect(paramsHash({ ...DEFAULT_RISK_PARAMS, largeAmountMinor: 100_001n })).not.toBe(base);
  });
});
