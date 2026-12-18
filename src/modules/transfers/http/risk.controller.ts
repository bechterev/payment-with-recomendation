import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, RequireRole, RolesGuard } from '../../../shared/http/auth.guard.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import type { RiskAssessment, RiskAssessmentStore } from '../risk/types.js';
import { RISK_ASSESSMENT_STORE } from '../tokens.js';
import { RATE_RULES } from './rate-rules.js';
import { riskQuerySchema, type RiskQuery } from './schemas.js';

interface RiskAssessmentView {
  readonly transferId: string;
  readonly userId: string;
  readonly currency: string;
  readonly score: number;
  readonly bucket: string;
  readonly reasons: RiskAssessment['reasons'];
  readonly features: RiskAssessment['features'];
  readonly rulesVersion: string;
  readonly paramsHash: string;
  readonly computedAt: string;
}

const toView = (a: RiskAssessment): RiskAssessmentView => ({
  transferId: a.transferId,
  userId: a.userId,
  currency: a.currency,
  score: a.score,
  bucket: a.bucket,
  reasons: a.reasons,
  features: a.features,
  rulesVersion: a.rulesVersion,
  paramsHash: a.paramsHash,
  computedAt: a.computedAt.toISOString(),
});

/** What the risk rules made of payments (ADR 0027): for operators, read only. */
@Controller('operator/risk-assessments')
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class RiskController {
  constructor(
    @Optional() @Inject(RISK_ASSESSMENT_STORE) private readonly store?: RiskAssessmentStore,
  ) {}

  @Get()
  @RequireRole('operator')
  @RateLimit(RATE_RULES.risk)
  async list(
    @Query({ schema: riskQuerySchema }) query: RiskQuery,
  ): Promise<{ items: RiskAssessmentView[] }> {
    if (this.store === undefined) throw new NotFoundException();
    const found = await this.store.find({
      limit: query.limit,
      ...(query.transferId === undefined ? {} : { transferId: query.transferId }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      ...(query.bucket === undefined ? {} : { bucket: query.bucket }),
      ...(query.rulesVersion === undefined ? {} : { rulesVersion: query.rulesVersion }),
    });
    return { items: found.map(toView) };
  }
}
