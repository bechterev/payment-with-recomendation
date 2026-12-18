import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  AuthGuard,
  CurrentUserId,
  RequireRole,
  RolesGuard,
} from '../../../shared/http/auth.guard.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { RiskCaseService } from '../risk/cases.js';
import type { RuleStats } from '../risk/rule-stats.js';
import type { RiskCase } from '../risk/types.js';
import { RATE_RULES } from './rate-rules.js';
import {
  riskCaseDecisionSchema,
  riskCaseListSchema,
  type RiskCaseDecisionBody,
  type RiskCaseListQuery,
} from './schemas.js';

interface RiskCaseView {
  /** The payment's id. */
  readonly id: string;
  readonly userId: string;
  readonly score: number;
  readonly bucket: string;
  readonly rulesVersion: string;
  readonly status: string;
  readonly openedAt: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
  readonly note?: string;
}

const toView = (c: RiskCase): RiskCaseView => ({
  id: c.id,
  userId: c.userId,
  score: c.score,
  bucket: c.bucket,
  rulesVersion: c.rulesVersion,
  status: c.status,
  openedAt: c.openedAt.toISOString(),
  ...(c.decidedBy === undefined ? {} : { decidedBy: c.decidedBy }),
  ...(c.decidedAt === undefined ? {} : { decidedAt: c.decidedAt.toISOString() }),
  ...(c.note === undefined ? {} : { note: c.note }),
});

/**
 * The review queue of payments the risk rules flagged (ADR 0028). The reasons behind a case are in
 * `GET /operator/risk-assessments?transferId=<id>`. Deciding moves no money.
 */
@Controller('operator/risk-cases')
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class RiskCasesController {
  constructor(@Inject(RiskCaseService) private readonly cases: RiskCaseService) {}

  /** Oldest first: the queue is worked in the order it arrived. */
  @Get()
  @RequireRole('operator')
  @RateLimit(RATE_RULES.risk)
  async list(
    @Query({ schema: riskCaseListSchema }) query: RiskCaseListQuery,
  ): Promise<{ items: RiskCaseView[] }> {
    return { items: (await this.cases.list(query.status)).map(toView) };
  }

  /** What the verdicts say about each rule: how often a flag it took part in was right. */
  @Get('stats')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.risk)
  stats(): Promise<RuleStats> {
    return this.cases.stats();
  }

  @Post(':id/decide')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.risk)
  @HttpCode(200)
  async decide(
    @CurrentUserId() operatorId: string,
    @Param('id') id: string,
    @Body({ schema: riskCaseDecisionSchema }) body: RiskCaseDecisionBody,
  ): Promise<RiskCaseView> {
    return toView(
      await this.cases.decide({ operatorId, caseId: id, decision: body.decision, note: body.note }),
    );
  }
}
