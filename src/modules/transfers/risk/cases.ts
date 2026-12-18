import type { Clock } from '../../../shared/clock.js';
import { RiskCaseDecidedError, RiskCaseNotFoundError } from '../errors.js';
import type { RiskCase, RiskCaseStatus, RiskCaseStore } from './types.js';

const LIST_LIMIT = 50;

/** The review queue: what operators decide about flagged payments (ADR 0028). Moves no money. */
export class RiskCaseService {
  constructor(private readonly deps: { readonly store: RiskCaseStore; readonly clock: Clock }) {}

  /** Oldest first: the case that has waited longest comes first. */
  list(status: RiskCaseStatus | undefined): Promise<readonly RiskCase[]> {
    return this.deps.store.list(status, LIST_LIMIT);
  }

  /**
   * Confirms fraud or dismisses a false alarm, once. Of two operators deciding at the same time one
   * wins and the other gets `RiskCaseDecidedError`; deciding again later is refused too, also for the
   * operator who decided, so a decision cannot be quietly turned around.
   */
  async decide(command: {
    readonly operatorId: string;
    readonly caseId: string;
    readonly decision: 'confirmed' | 'dismissed';
    readonly note: string;
  }): Promise<RiskCase> {
    const found = await this.deps.store.get(command.caseId);
    if (found === undefined) throw new RiskCaseNotFoundError();
    const decision = {
      status: command.decision,
      decidedBy: command.operatorId,
      decidedAt: this.deps.clock.now(),
      note: command.note,
    } as const;
    if (!(await this.deps.store.decide(found.id, decision))) throw new RiskCaseDecidedError();
    return { ...found, ...decision };
  }
}
