import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Put,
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
import { kycLevelSchema, type KycLevelBody } from './schemas.js';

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
}
