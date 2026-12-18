import type { RiskAssessment, RiskAssessmentStore, RiskQuery } from './types.js';

/** Test double and simulator store: the same rules as the Mongo one, in memory. */
export class InMemoryRiskStore implements RiskAssessmentStore {
  private readonly items = new Map<string, RiskAssessment>();

  save(assessment: RiskAssessment): Promise<void> {
    const key = `${assessment.transferId}:${assessment.rulesVersion}`;
    if (!this.items.has(key)) this.items.set(key, assessment);
    return Promise.resolve();
  }

  find(query: RiskQuery): Promise<readonly RiskAssessment[]> {
    return Promise.resolve(
      [...this.items.values()]
        .filter(
          (a) =>
            (query.transferId === undefined || a.transferId === query.transferId) &&
            (query.userId === undefined || a.userId === query.userId) &&
            (query.bucket === undefined || a.bucket === query.bucket) &&
            (query.rulesVersion === undefined || a.rulesVersion === query.rulesVersion),
        )
        .sort(
          (a, b) =>
            b.computedAt.getTime() - a.computedAt.getTime() ||
            (a.transferId < b.transferId ? 1 : a.transferId > b.transferId ? -1 : 0),
        )
        .slice(0, query.limit),
    );
  }
}
