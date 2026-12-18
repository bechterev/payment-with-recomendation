import { describe, expect, it, vi } from 'vitest';
import { RULES_VERSIONS } from './rules.js';
import { report, simulate } from './testing/simulator.js';

/**
 * The simulator itself (ADR 0027): repeatable, complete, and the same payments for every rules
 * version. The floors for the rules are in eval.floors.test.ts. Fraud here is invented by us: this
 * measures that the rules do what we meant, not what real criminals do.
 */
// A month takes a couple of seconds to run, more under coverage.
vi.setConfig({ testTimeout: 60_000 });

describe('the simulated month', () => {
  it('is repeatable: the same seed gives the same month and the same numbers', async () => {
    const a = await simulate(7);
    const b = await simulate(7);

    for (const v of RULES_VERSIONS) expect(report(a, v)).toEqual(report(b, v));
  });
  it('differs between seeds', async () => {
    const a = report(await simulate(7), '2026-12-v2');
    const b = report(await simulate(8), '2026-12-v2');

    expect(a.flagged).not.toBe(b.flagged);
  });
  it('assesses every user payment once for every rules version', async () => {
    const s = await simulate(3);

    for (const v of RULES_VERSIONS) {
      const ofVersion = s.assessments.get(v);
      expect(ofVersion?.size).toBe(s.labelled.length);
      for (const item of s.labelled) expect(ofVersion?.has(item.transferId)).toBe(true);
    }
  });
  it('can run a single rules version', async () => {
    const s = await simulate(3, undefined, ['2026-12-v1']);

    expect([...s.assessments.keys()]).toEqual(['2026-12-v1']);
  });
});
