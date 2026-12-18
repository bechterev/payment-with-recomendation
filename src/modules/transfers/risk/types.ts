import type { Currency } from '../../../shared/money.js';

export type RiskBucket = 'low' | 'medium' | 'high';

/** Plain values only, so an assessment can be stored, shown and compared as it is. Money is a decimal string. */
export type RiskValue = string | number | boolean;
export type RiskSnapshot = Readonly<Record<string, RiskValue>>;

export interface RiskReason {
  readonly code: string;
  readonly weight: number;
  /** The numbers that made the rule fire: what an operator needs to judge it. */
  readonly evidence: RiskSnapshot;
}

/**
 * How suspicious one payment looked when it was made (ADR 0027). Advisory only: nothing in the payment
 * path reads it. One per payment and rules version, so a new version can run beside the old one.
 */
export interface RiskAssessment {
  readonly transferId: string;
  readonly userId: string;
  readonly currency: Currency;
  readonly score: number;
  readonly bucket: RiskBucket;
  readonly reasons: readonly RiskReason[];
  /** Every input the rules saw, not only those that fired: needed to judge and retrain later. */
  readonly features: RiskSnapshot;
  readonly rulesVersion: string;
  /** Identifies the thresholds in force, so two runs of one version with different settings differ. */
  readonly paramsHash: string;
  readonly computedAt: Date;
}

export interface RiskQuery {
  readonly transferId?: string;
  readonly userId?: string;
  readonly bucket?: RiskBucket;
  readonly rulesVersion?: string;
  readonly limit: number;
}

export interface RiskAssessmentStore {
  /** Keeps the first assessment of a (payment, rules version): saving it again changes nothing. */
  save(assessment: RiskAssessment): Promise<void>;
  /** Newest first. */
  find(query: RiskQuery): Promise<readonly RiskAssessment[]>;
}
