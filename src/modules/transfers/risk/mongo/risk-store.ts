import { MongoServerError, type Db, type Filter } from 'mongodb';
import {
  collectionsOf,
  type Collections,
  type RiskAssessmentDoc,
  type RiskCaseDoc,
} from '../../mongo/collections.js';
import type {
  RiskAssessment,
  RiskAssessmentStore,
  RiskCase,
  RiskCaseDecision,
  RiskCaseStatus,
  RiskCaseStore,
  RiskQuery,
} from '../types.js';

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

const toCase = (d: RiskCaseDoc): RiskCase => ({
  id: d._id,
  userId: d.userId,
  score: d.score,
  bucket: d.bucket,
  rulesVersion: d.rulesVersion,
  status: d.status,
  openedAt: d.openedAt,
  ...(d.decidedBy === undefined ? {} : { decidedBy: d.decidedBy }),
  ...(d.decidedAt === undefined ? {} : { decidedAt: d.decidedAt }),
  ...(d.note === undefined ? {} : { note: d.note }),
});

export class MongoRiskCaseStore implements RiskCaseStore {
  private readonly c: Collections;

  constructor(db: Db) {
    this.c = collectionsOf(db);
  }

  async open(riskCase: RiskCase): Promise<boolean> {
    try {
      await this.c.riskCases.insertOne({
        _id: riskCase.id,
        userId: riskCase.userId,
        score: riskCase.score,
        bucket: riskCase.bucket,
        rulesVersion: riskCase.rulesVersion,
        status: riskCase.status,
        openedAt: riskCase.openedAt,
      });
      return true;
    } catch (error) {
      // One case per payment: the first stays.
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) return false;
      throw error;
    }
  }

  async get(id: string): Promise<RiskCase | undefined> {
    const d = await this.c.riskCases.findOne({ _id: id });
    return d ? toCase(d) : undefined;
  }

  async list(status: RiskCaseStatus | undefined, limit: number): Promise<readonly RiskCase[]> {
    const docs = await this.c.riskCases
      .find(status === undefined ? {} : { status })
      .sort({ openedAt: 1, _id: 1 })
      .limit(limit)
      .toArray();
    return docs.map(toCase);
  }

  async decide(id: string, decision: RiskCaseDecision): Promise<boolean> {
    const result = await this.c.riskCases.updateOne(
      { _id: id, status: 'open' },
      {
        $set: {
          status: decision.status,
          decidedBy: decision.decidedBy,
          decidedAt: decision.decidedAt,
          note: decision.note,
        },
      },
    );
    return result.matchedCount === 1;
  }
}
