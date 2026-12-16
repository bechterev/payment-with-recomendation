import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Inject,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  AuthGuard,
  CurrentUserId,
  RequireRole,
  RolesGuard,
} from '../../../shared/http/auth.guard.js';
import { RefundService, ReversalService } from '../adjustments.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { RATE_RULES } from './rate-rules.js';
import type { AccountRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY } from '../tokens.js';
import {
  accountIdSchema,
  idempotencyKeySchema,
  refundSchema,
  reversalSchema,
  type RefundBody,
  type ReversalBody,
} from './schemas.js';
import { toTransferView, type TransferView } from './transfer-view.js';

const keyOrThrow = (raw: string | undefined): string => {
  const key = idempotencyKeySchema.safeParse(raw);
  if (!key.success) {
    throw new BadRequestException(
      'Idempotency-Key header is required (1-128 chars of A-Z a-z 0-9 . _ : -)',
    );
  }
  return key.data;
};

/** The recipient of a payment sends all or part of it back. */
@Controller('transfers')
@UseGuards(AuthGuard, RateLimitGuard)
export class RefundsController {
  constructor(
    @Inject(RefundService) private readonly refunds: RefundService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

  @Post(':id/refund')
  @RateLimit(RATE_RULES.refund)
  async refund(
    @CurrentUserId() ownerId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body({ schema: refundSchema }) body: RefundBody,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TransferView> {
    const { transfer, replayed } = await this.refunds.execute({
      ownerId,
      idempotencyKey: keyOrThrow(rawKey),
      transferId: id,
      ...body,
    });
    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return toTransferView(transfer, this.accounts);
  }
}

/** Operator tools. Every route here needs the `operator` role. */
@Controller('operator')
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class OperatorController {
  constructor(
    @Inject(ReversalService) private readonly reversals: ReversalService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

  @Post('transfers/:id/reverse')
  @RequireRole('operator')
  @RateLimit(RATE_RULES.reversal)
  async reverse(
    @CurrentUserId() operatorId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body({ schema: reversalSchema }) body: ReversalBody,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TransferView> {
    const { transfer, replayed } = await this.reversals.execute({
      operatorId,
      idempotencyKey: keyOrThrow(rawKey),
      transferId: id,
      reason: body.reason,
    });
    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return toTransferView(transfer, this.accounts);
  }
}
