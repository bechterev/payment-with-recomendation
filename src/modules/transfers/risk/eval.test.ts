import { describe, expect, it, vi } from 'vitest';
import { report, simulate } from './testing/simulator.js';

/**
 * The simulator itself (ADR 0027): repeatable, and complete. The floors for the rules are in
 * eval.floors.test.ts. Fraud here is invented by us: this measures that the rules do what we meant,
 * not what real criminals do.
 */
// A month takes a couple of seconds to run, more under coverage.
vi.setConfig({ testTimeout: 60_000 });

describe('the simulated month', () => {
  it('is repeatable: the same seed gives the same month and the same numbers', async () => {
    const a = report(await simulate(7));
    const b = report(await simulate(7));

    expect(a).toEqual(b);
  });
  it('differs between seeds', async () => {
    expect(report(await simulate(7)).flagged).not.toBe(report(await simulate(8)).flagged);
  });
  it('assesses every user payment, once', async () => {
    const s = await simulate(3);

    expect(s.assessments.size).toBe(s.labelled.length);
    for (const item of s.labelled) expect(s.assessments.has(item.transferId)).toBe(true);
  });
});
