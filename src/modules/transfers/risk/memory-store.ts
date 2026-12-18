import type {
  RiskAssessment,
  RiskAssessmentStore,
  RiskCase,
  RiskCaseDecision,
  RiskCaseStatus,
  RiskCaseStore,
  RiskQuery,
} from './types.js';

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

export class InMemoryRiskCaseStore implements RiskCaseStore {
  private readonly items = new Map<string, RiskCase>();

  open(riskCase: RiskCase): Promise<boolean> {
    if (this.items.has(riskCase.id)) return Promise.resolve(false);
    this.items.set(riskCase.id, riskCase);
    return Promise.resolve(true);
  }

  get(id: string): Promise<RiskCase | undefined> {
    return Promise.resolve(this.items.get(id));
  }

  list(status: RiskCaseStatus | undefined, limit: number): Promise<readonly RiskCase[]> {
    return Promise.resolve(
      [...this.items.values()]
        .filter((c) => status === undefined || c.status === status)
        .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || (a.id < b.id ? -1 : 1))
        .slice(0, limit),
    );
  }

  decide(id: string, decision: RiskCaseDecision): Promise<boolean> {
    const found = this.items.get(id);
    if (found?.status !== 'open') return Promise.resolve(false);
    this.items.set(id, { ...found, ...decision });
    return Promise.resolve(true);
  }
}
