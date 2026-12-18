import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { isUserId } from '../../../shared/auth/jwt.js';
import {
  AuthGuard,
  CurrentUserId,
  RequireRole,
  RolesGuard,
} from '../../../shared/http/auth.guard.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { KycService, type KycStatus } from '../kyc.js';
import { RATE_RULES } from './rate-rules.js';
import { toKycRequestView, type KycRequestView } from './kyc-request-view.js';
import {
  kycLevelSchema,
  kycRequestSchema,
  rejectionSchema,
  reversalListQuerySchema,
  type KycLevelBody,
  type KycRequestBody,
  type RejectionBody,
  type ReversalListQuery,
} from './schemas.js';

interface KycView {
  readonly userId: string;
  readonly level: string;
  /** Minor units of the payment's currency; null means no limit. */
  readonly limits: { readonly perTransfer: string | null; readonly dailySend: string | null };
}

const toView = (status: KycStatus): KycView => ({
  userId: status.userId,
  level: status.level,
  limits: {
    perTransfer: status.limits.perTransferMinor?.toString() ?? null,
    dailySend: status.limits.dailySendMinor?.toString() ?? null,
  },
});

const userIdOf = (value: string): string => {
  if (!isUserId(value)) throw new BadRequestException('invalid user id');
  return value;
};

/**
 * Verification levels (KYC, ADR 0023). A user reads their own level and what it allows, so a refused
 * payment can be explained; only an operator sets a level.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class KycController {
  constructor(@Inject(KycService) private readonly kyc: KycService) {}

  @Get('kyc')
  async own(@CurrentUserId() userId: string): Promise<KycView> {
    return toView(await this.kyc.status(userId));
  }

  @Get('operator/users/:userId/kyc')
  @RequireRole('operator')
  async of(@Param('userId') userId: string): Promise<KycView> {
    return toView(await this.kyc.status(userIdOf(userId)));
  }

  /** Lowers or keeps a level at once. Raising one is refused here: it goes through a request. */
  @Put('operator/users/:userId/kyc')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.kyc)
  async set(
    @CurrentUserId() operatorId: string,
    @Param('userId') userId: string,
    @Body({ schema: kycLevelSchema }) body: KycLevelBody,
  ): Promise<KycView & { readonly setBy: string; readonly setAt: string }> {
    const record = await this.kyc.set({ operatorId, userId: userIdOf(userId), level: body.level });
    return {
      ...toView(await this.kyc.status(record.userId)),
      setBy: record.setBy,
      setAt: record.setAt.toISOString(),
    };
  }

  /** Asks to raise a user's level. Nothing changes until a different operator approves (ADR 0024). */
  @Post('operator/kyc-requests')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.kyc)
  async ask(
    @CurrentUserId() operatorId: string,
    @Body({ schema: kycRequestSchema }) body: KycRequestBody,
  ): Promise<KycRequestView> {
    const request = await this.kyc.request({
      operatorId,
      userId: userIdOf(body.userId),
      level: body.level,
    });
    return toKycRequestView(request);
  }

  @Get('operator/kyc-requests')
  @RequireRole('operator')
  async list(
    @Query({ schema: reversalListQuerySchema }) query: ReversalListQuery,
  ): Promise<{ items: KycRequestView[] }> {
    return { items: (await this.kyc.list(query.status)).map(toKycRequestView) };
  }

  /** A different operator than the one who asked; the same one gets 403 `same_operator`. */
  @Post('operator/kyc-requests/:id/approve')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.kyc)
  @HttpCode(200)
  async approve(
    @CurrentUserId() operatorId: string,
    @Param('id') requestId: string,
  ): Promise<{ request: KycRequestView; kyc: KycView }> {
    const { request } = await this.kyc.approve({ operatorId, requestId });
    return {
      request: toKycRequestView(request),
      kyc: toView(await this.kyc.status(request.userId)),
    };
  }

  @Post('operator/kyc-requests/:id/reject')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.kyc)
  @HttpCode(200)
  async reject(
    @CurrentUserId() operatorId: string,
    @Param('id') requestId: string,
    @Body({ schema: rejectionSchema }) body: RejectionBody,
  ): Promise<KycRequestView> {
    const request = await this.kyc.reject({
      operatorId,
      requestId,
      ...(body.note === undefined ? {} : { note: body.note }),
    });
    return toKycRequestView(request);
  }
}
