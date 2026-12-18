import type { RiskAssessment, RiskCase } from './types.js';

export interface RuleStat {
  readonly code: string;
  /** Decided cases in which the rule was among the reasons. */
  readonly fired: number;
  readonly confirmed: number;
  readonly dismissed: number;
  /** confirmed / fired, in percent, rounded. */
  readonly precisionPct: number;
}

export interface RuleStats {
  /** Decided cases looked at, and how they were decided. */
  readonly decided: number;
  readonly confirmed: number;
  readonly dismissed: number;
  /** Most useful rules first. */
  readonly rules: readonly RuleStat[];
}

/**
 * What operators' verdicts say about the rules (ADR 0028): for each rule, how often a flag it took part in
 * was right. A case counts for the rules of the assessment that raised it. Open cases and cases whose
 * assessment is missing are left out. With few decisions the percentages mean little: read `fired`.
 */
export const ruleStats = (
  decided: readonly RiskCase[],
  assessmentOf: (c: RiskCase) => RiskAssessment | undefined,
): RuleStats => {
  const byRule = new Map<string, { fired: number; confirmed: number }>();
  let confirmed = 0;
  let dismissed = 0;
  for (const c of decided) {
    if (c.status === 'open') continue;
    const assessment = assessmentOf(c);
    if (assessment === undefined) continue;
    const right = c.status === 'confirmed';
    if (right) confirmed += 1;
    else dismissed += 1;
    for (const reason of assessment.reasons) {
      const entry = byRule.get(reason.code) ?? { fired: 0, confirmed: 0 };
      entry.fired += 1;
      if (right) entry.confirmed += 1;
      byRule.set(reason.code, entry);
    }
  }
  const rules = [...byRule.entries()]
    .map(([code, e]) => ({
      code,
      fired: e.fired,
      confirmed: e.confirmed,
      dismissed: e.fired - e.confirmed,
      precisionPct: Math.round((e.confirmed * 100) / e.fired),
    }))
    .sort(
      (a, b) => b.precisionPct - a.precisionPct || b.fired - a.fired || (a.code < b.code ? -1 : 1),
    );
  return { decided: confirmed + dismissed, confirmed, dismissed, rules };
};
