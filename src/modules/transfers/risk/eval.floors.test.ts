import { beforeAll, describe, expect, it } from 'vitest';
import { formatReport, report, simulate, type Report } from './testing/simulator.js';

/**
 * Floors for the risk rules on simulated months (ADR 0027): a change that makes the rules worse
 * fails here. Several seeds, so that a floor is not tuned to one lucky month. The floors sit a little
 * below what the rules reach now; raise them when the rules get better.
 *
 * Known weak spots, on purpose not asserted as good: mule collecting (many senders, each looking
 * ordinary) and the first payments of a burst are mostly missed; a big legitimate payment to someone
 * new is always flagged.
 */
const SEEDS = [1, 2, 3] as const;
const reports = new Map<number, Report>();

const share = (r: Report, scenario: string): number => {
  const s = r.byScenario[scenario];
  if (s === undefined) throw new Error(`no scenario ${scenario}`);
  return s.flagged / s.payments;
};

beforeAll(async () => {
  for (const seed of SEEDS) reports.set(seed, report(await simulate(seed)));
  process.stdout.write(`\nsimulated month, seed 1\n${formatReport(reports.get(1) as Report)}\n`);
}, 60_000);

describe.each(SEEDS)('risk rules, seed %i', (seed) => {
  const r = (): Report => reports.get(seed) as Report;

  it('looks at a month of about a thousand payments with a known amount of fraud', () => {
    expect(r().payments).toBeGreaterThan(900);
    expect(r().fraudPayments).toBe(77);
  });
  it('catches a good part of the fraud with few false alarms and a workable number of alerts', () => {
    expect(r().recall).toBeGreaterThanOrEqual(0.4);
    expect(r().precision).toBeGreaterThanOrEqual(0.65);
    expect(r().alertRate).toBeLessThanOrEqual(0.07);
  });
  it('leaves ordinary people and shops alone', () => {
    expect(share(r(), 'normal')).toBeLessThanOrEqual(0.02);
    expect(share(r(), 'merchant')).toBeLessThanOrEqual(0.1);
  });
  it('catches what the rules were written for', () => {
    expect(share(r(), 'card_cash_out')).toBeGreaterThanOrEqual(0.9);
    expect(share(r(), 'round_trip')).toBeGreaterThanOrEqual(0.9);
    expect(share(r(), 'takeover')).toBeGreaterThanOrEqual(0.4);
    expect(share(r(), 'structuring')).toBeGreaterThanOrEqual(0.5);
    expect(share(r(), 'mule_fan_out')).toBeGreaterThanOrEqual(0.15);
  });
});
