import { describe, expect, it } from 'vitest';
import { ruleStats } from './rule-stats.js';
import type { RiskAssessment, RiskCase } from './types.js';

const kase = (id: string, status: RiskCase['status']): RiskCase => ({
  id,
  userId: 'u',
  score: 70,
  bucket: 'high',
  rulesVersion: 'v',
  status,
  openedAt: new Date(0),
});
const assessed = (id: string, ...codes: string[]): RiskAssessment => ({
  transferId: id,
  userId: 'u',
  currency: 'EUR',
  score: 70,
  bucket: 'high',
  reasons: codes.map((code) => ({ code, weight: 30, evidence: {} })),
  features: {},
  rulesVersion: 'v',
  paramsHash: 'h',
  computedAt: new Date(0),
});

describe('ruleStats', () => {
  it('counts, for each rule, the verdicts of the cases it took part in', () => {
    const list = [kase('a', 'confirmed'), kase('b', 'dismissed'), kase('c', 'confirmed')];
    const by: Record<string, RiskAssessment> = {
      a: assessed('a', 'fan_in', 'new_payee_large'),
      b: assessed('b', 'new_payee_large'),
      c: assessed('c', 'fan_in'),
    };

    const stats = ruleStats(list, (c) => by[c.id]);

    expect(stats).toEqual({
      decided: 3,
      confirmed: 2,
      dismissed: 1,
      rules: [
        { code: 'fan_in', fired: 2, confirmed: 2, dismissed: 0, precisionPct: 100 },
        { code: 'new_payee_large', fired: 2, confirmed: 1, dismissed: 1, precisionPct: 50 },
      ],
    });
  });
  it('rounds the percentage and orders ties by how often a rule fired, then by name', () => {
    const list = [
      kase('a', 'confirmed'),
      kase('b', 'dismissed'),
      kase('c', 'dismissed'),
      kase('d', 'confirmed'),
    ];
    const by: Record<string, RiskAssessment> = {
      a: assessed('a', 'z_rule', 'x_rule'),
      b: assessed('b', 'z_rule'),
      c: assessed('c', 'z_rule'),
      d: assessed('d', 'y_rule', 'x_rule'),
    };

    expect(ruleStats(list, (c) => by[c.id]).rules.map((r) => [r.code, r.precisionPct])).toEqual([
      ['x_rule', 100],
      ['y_rule', 100],
      ['z_rule', 33],
    ]);
  });
  it('leaves out open cases and cases without an assessment', () => {
    const list = [kase('a', 'open'), kase('b', 'confirmed'), kase('c', 'dismissed')];

    const stats = ruleStats(list, (c) => (c.id === 'b' ? undefined : assessed(c.id, 'r')));

    expect(stats.decided).toBe(1);
    expect(stats.rules).toEqual([
      { code: 'r', fired: 1, confirmed: 0, dismissed: 1, precisionPct: 0 },
    ]);
  });
  it('says nothing when nothing is decided', () => {
    expect(ruleStats([], () => undefined)).toEqual({
      decided: 0,
      confirmed: 0,
      dismissed: 0,
      rules: [],
    });
  });
});
