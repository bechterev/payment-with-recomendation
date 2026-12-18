import { beforeAll, describe, expect, it } from 'vitest';
import type { RulesVersion } from './rules.js';
import { formatReport, report, simulate, type Report } from './testing/simulator.js';

/**
 * Floors for the risk rules on simulated months (ADR 0027): a change that makes the rules worse
 * fails here. Several seeds, so that a floor is not tuned to one lucky month. The floors sit a little
 * below what each version reaches now; raise them when the rules get better. Both versions run on
 * the very same payments, which is how a new version is judged against the old one.
 *
 * Known weak spots, on purpose not asserted as good: the first payments to a mule, and the many
 * ordinary-looking payments to one, are still mostly missed; a big legitimate payment to someone new
 * is always flagged.
 */
const SEEDS = [1, 2, 3] as const;
const VERSIONS = ['2026-12-v1', '2026-12-v2'] as const;
const reports = new Map<string, Report>();
const of = (seed: number, version: RulesVersion): Report => {
  const r = reports.get(`${String(seed)}/${version}`);
  if (r === undefined) throw new Error('no report');
  return r;
};
const share = (r: Report, scenario: string): number => {
  const s = r.byScenario[scenario];
  if (s === undefined) throw new Error(`no scenario ${scenario}`);
  return s.flagged / s.payments;
};

beforeAll(async () => {
  for (const seed of SEEDS) {
    const month = await simulate(seed);
    for (const v of VERSIONS) reports.set(`${String(seed)}/${v}`, report(month, v));
  }
  for (const v of VERSIONS) {
    process.stdout.write(`\nrules ${v}, seed 1\n${formatReport(of(1, v))}\n`);
  }
}, 120_000);

/** What each version must keep reaching: v1 is frozen at what it did, v2 at what it gained. */
const FLOORS = {
  '2026-12-v1': {
    recall: 0.4,
    precision: 0.65,
    alertRate: 0.07,
    takeover: 0.4,
    mule_fan_out: 0.15,
    mule_fan_in: 0,
  },
  '2026-12-v2': {
    recall: 0.55,
    precision: 0.72,
    alertRate: 0.08,
    takeover: 0.75,
    mule_fan_out: 0.25,
    mule_fan_in: 0.3,
  },
} as const;

describe.each(SEEDS)('seed %i', (seed) => {
  it('looks at a month of about a thousand payments with a known amount of fraud', () => {
    expect(of(seed, '2026-12-v2').payments).toBeGreaterThan(900);
    expect(of(seed, '2026-12-v2').fraudPayments).toBe(77);
  });

  describe.each(VERSIONS)('rules %s', (version) => {
    const floor = FLOORS[version];

    it('catches a good part of the fraud with few false alarms and a workable number of alerts', () => {
      const r = of(seed, version);

      expect(r.recall).toBeGreaterThanOrEqual(floor.recall);
      expect(r.precision).toBeGreaterThanOrEqual(floor.precision);
      expect(r.alertRate).toBeLessThanOrEqual(floor.alertRate);
    });
    it('leaves ordinary people and shops alone', () => {
      expect(share(of(seed, version), 'normal')).toBeLessThanOrEqual(0.02);
      expect(share(of(seed, version), 'merchant')).toBeLessThanOrEqual(0.1);
    });
    it('catches what the rules were written for', () => {
      const r = of(seed, version);

      expect(share(r, 'card_cash_out')).toBeGreaterThanOrEqual(0.9);
      expect(share(r, 'round_trip')).toBeGreaterThanOrEqual(0.9);
      expect(share(r, 'structuring')).toBeGreaterThanOrEqual(0.5);
      expect(share(r, 'takeover')).toBeGreaterThanOrEqual(floor.takeover);
      expect(share(r, 'mule_fan_out')).toBeGreaterThanOrEqual(floor.mule_fan_out);
      expect(share(r, 'mule_fan_in')).toBeGreaterThanOrEqual(floor.mule_fan_in);
    });
  });

  it('shows v2 as better than v1 and not noisier on ordinary payments', () => {
    const v1 = of(seed, '2026-12-v1');
    const v2 = of(seed, '2026-12-v2');

    expect(v2.recall).toBeGreaterThan(v1.recall + 0.1);
    expect(v2.precision).toBeGreaterThanOrEqual(v1.precision);
    expect(v2.byScenario['normal']?.flagged).toBeLessThanOrEqual(
      v1.byScenario['normal']?.flagged ?? 0,
    );
    expect(v2.byScenario['merchant']?.flagged).toBeLessThanOrEqual(
      v1.byScenario['merchant']?.flagged ?? 0,
    );
  });
});
