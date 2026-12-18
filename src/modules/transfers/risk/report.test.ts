import { describe, expect, it } from 'vitest';
import type { RiskAssessment, RiskBucket } from './types.js';
import { formatReport, report, type Labelled, type Simulation } from './testing/simulator.js';

const assessed = (transferId: string, bucket: RiskBucket): [string, RiskAssessment] => [
  transferId,
  {
    transferId,
    userId: 'u',
    currency: 'EUR',
    score: 0,
    bucket,
    reasons: [],
    features: {},
    rulesVersion: 'v',
    paramsHash: 'h',
    computedAt: new Date(0),
  },
];
const label = (transferId: string, scenario: Labelled['scenario'], fraud: boolean): Labelled => ({
  transferId,
  scenario,
  fraud,
});

describe('report', () => {
  const simulation: Simulation = {
    labelled: [
      label('a', 'takeover', true), // caught (high)
      label('b', 'takeover', true), // caught (medium)
      label('c', 'takeover', true), // missed (low)
      label('d', 'structuring', true), // missed (no assessment at all)
      label('e', 'normal', false), // false alarm
      label('f', 'normal', false),
      label('g', 'normal', false),
    ],
    assessments: new Map([
      [
        '2026-12-v2',
        new Map([
          assessed('a', 'high'),
          assessed('b', 'medium'),
          assessed('c', 'low'),
          assessed('e', 'medium'),
          assessed('f', 'low'),
          assessed('g', 'low'),
        ]),
      ],
      ['2026-12-v1', new Map([assessed('a', 'low'), assessed('e', 'high')])],
    ]),
  };

  it('counts medium and high as flagged, and a missing assessment as not flagged', () => {
    expect(report(simulation, '2026-12-v2')).toEqual({
      payments: 7,
      flagged: 3,
      fraudPayments: 4,
      caught: 2,
      precision: 2 / 3,
      recall: 0.5,
      alertRate: 3 / 7,
      byScenario: {
        takeover: { payments: 3, flagged: 2 },
        structuring: { payments: 1, flagged: 0 },
        normal: { payments: 3, flagged: 1 },
      },
    });
  });
  it('scores each rules version on its own assessments', () => {
    const v1 = report(simulation, '2026-12-v1');

    expect(v1).toMatchObject({ flagged: 1, caught: 0, recall: 0, precision: 0 });
  });
  it('has no division by zero for an empty month', () => {
    expect(report({ labelled: [], assessments: new Map() }, '2026-12-v2')).toMatchObject({
      precision: 0,
      recall: 0,
      alertRate: 0,
    });
  });
  it('prints one line per scenario and a summary', () => {
    const text = formatReport(report(simulation, '2026-12-v2'));

    expect(text).toContain('takeover        yes');
    expect(text).toContain('normal          no');
    expect(text).toContain('alert rate 42.9%');
    expect(text).toContain('precision 66.7%, recall 50.0%');
  });
});
