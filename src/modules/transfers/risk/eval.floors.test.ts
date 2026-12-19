import { beforeAll, describe, expect, it } from 'vitest';
import type { RulesVersion } from './rules.js';
import { formatReport, report, simulate, type Report } from './testing/simulator.js';

/**
 * Floors for the risk rules on simulated months (ADR 0027): a change that makes the rules worse
 * fails here. Several seeds, so that a floor is not tuned to one lucky month. The floors sit a little
 * below what each version reaches now; raise them when the rules get better. All versions run on
 * the very same payments, which is how a new version is judged against the old one.
 *
 * Known weak spots, on purpose not asserted as good: the first payments to a mule, and the many
 * ordinary-looking payments to one, are still mostly missed; a big legitimate payment to someone new
 * is always flagged.
 */
const SEEDS = [1, 2, 3] as const;
const VERSIONS = ['2026-12-v1', '2026-12-v2', '2026-12-v3'] as const;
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

/**
 * What each version must keep reaching. The month grew with the way-station scenario (`mule_relay`),
 * which v1 and v2 have no rule for: their recall fell from 45% and 66% to 37.6% and 53.5% (seed 1), and their
 * floors with it. The versions themselves did not change.
 */
const FLOORS = {
  '2026-12-v1': {
    recall: 0.33,
    precision: 0.68,
    alertRate: 0.07,
    takeover: 0.4,
    mule_fan_out: 0.15,
    mule_fan_in: 0,
    mule_relay: 0,
  },
  '2026-12-v2': {
    recall: 0.5,
    precision: 0.75,
    alertRate: 0.08,
    takeover: 0.75,
    mule_fan_out: 0.25,
    mule_fan_in: 0.3,
    mule_relay: 0.1,
  },
  '2026-12-v3': {
    recall: 0.55,
    precision: 0.78,
    alertRate: 0.085,
    takeover: 0.75,
    mule_fan_out: 0.25,
    mule_fan_in: 0.3,
    mule_relay: 0.3,
  },
} as const;

describe.each(SEEDS)('seed %i', (seed) => {
  it('looks at a month of about a thousand payments with a known amount of fraud', () => {
    expect(of(seed, '2026-12-v2').payments).toBeGreaterThan(900);
    expect(of(seed, '2026-12-v2').fraudPayments).toBe(101);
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
      expect(share(r, 'mule_relay')).toBeGreaterThanOrEqual(floor.mule_relay);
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

  it('shows v3 as better than v2 where the recipient is a way station, and not noisier', () => {
    const v2 = of(seed, '2026-12-v2');
    const v3 = of(seed, '2026-12-v3');

    expect(v3.recall).toBeGreaterThan(v2.recall + 0.03);
    expect(v3.precision).toBeGreaterThanOrEqual(v2.precision);
    expect(share(v3, 'mule_relay')).toBeGreaterThanOrEqual(share(v2, 'mule_relay') + 0.15);
    expect(v3.byScenario['topup_spender']?.payments).toBeGreaterThan(0);
    expect(v3.byScenario['topup_spender']?.flagged).toBeLessThanOrEqual(
      v2.byScenario['topup_spender']?.flagged ?? 0,
    );
    expect(v3.byScenario['normal']?.flagged).toBeLessThanOrEqual(
      v2.byScenario['normal']?.flagged ?? 0,
    );
    expect(v3.byScenario['merchant']?.flagged).toBeLessThanOrEqual(
      v2.byScenario['merchant']?.flagged ?? 0,
    );
  });
});
