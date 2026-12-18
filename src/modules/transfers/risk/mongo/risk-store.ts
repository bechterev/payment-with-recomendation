import { MongoServerError, type Db, type Filter } from 'mongodb';
import {
  collectionsOf,
  type Collections,
  type RiskAssessmentDoc,
} from '../../mongo/collections.js';
import type { RiskAssessment, RiskAssessmentStore, RiskQuery } from '../types.js';

const DUPLICATE_KEY = 11000;

const toDoc = (a: RiskAssessment): RiskAssessmentDoc => ({
  _id: `${a.transferId}:${a.rulesVersion}`,
  transferId: a.transferId,
  userId: a.userId,
  currency: a.currency,
  score: a.score,
  bucket: a.bucket,
  reasons: a.reasons.map((r) => ({ code: r.code, weight: r.weight, evidence: { ...r.evidence } })),
  features: { ...a.features },
  rulesVersion: a.rulesVersion,
  paramsHash: a.paramsHash,
  computedAt: a.computedAt,
});

const fromDoc = (d: RiskAssessmentDoc): RiskAssessment => ({
  transferId: d.transferId,
  userId: d.userId,
  currency: d.currency,
  score: d.score,
  bucket: d.bucket,
  reasons: d.reasons,
  features: d.features,
  rulesVersion: d.rulesVersion,
  paramsHash: d.paramsHash,
  computedAt: d.computedAt,
});

export class MongoRiskAssessmentStore implements RiskAssessmentStore {
  private readonly c: Collections;

  constructor(db: Db) {
    this.c = collectionsOf(db);
  }

  async save(assessment: RiskAssessment): Promise<void> {
    try {
      await this.c.riskAssessments.insertOne(toDoc(assessment));
    } catch (error) {
      // The first assessment of a (payment, version) stays: running it twice is harmless.
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) return;
      throw error;
    }
  }

  async find(query: RiskQuery): Promise<readonly RiskAssessment[]> {
    const filter: Filter<RiskAssessmentDoc> = {
      ...(query.transferId === undefined ? {} : { transferId: query.transferId }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      ...(query.bucket === undefined ? {} : { bucket: query.bucket }),
      ...(query.rulesVersion === undefined ? {} : { rulesVersion: query.rulesVersion }),
    };
    const docs = await this.c.riskAssessments
      .find(filter)
      .sort({ computedAt: -1, _id: -1 })
      .limit(query.limit)
      .toArray();
    return docs.map(fromDoc);
  }
}
