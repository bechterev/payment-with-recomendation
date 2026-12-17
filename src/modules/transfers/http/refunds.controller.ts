import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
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
import { RefundService } from '../adjustments.js';
import { ReversalRequestService } from '../reversal-requests.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { RATE_RULES } from './rate-rules.js';
import type { AccountRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY } from '../tokens.js';
import {
  accountIdSchema,
  idempotencyKeySchema,
  refundSchema,
  rejectionSchema,
  reversalListQuerySchema,
  reversalRequestSchema,
  type RefundBody,
  type RejectionBody,
  type ReversalListQuery,
  type ReversalRequestBody,
} from './schemas.js';
import { toReversalRequestView, type ReversalRequestView } from './reversal-request-view.js';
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

/**
 * Operator tools. Every route here needs the `operator` role. A reversal takes two operators:
 * one asks, a different one approves (ADR 0018). There is no one-step reversal.
 */
@Controller('operator/reversal-requests')
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class OperatorController {
  constructor(
    @Inject(ReversalRequestService) private readonly reversals: ReversalRequestService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

  @Post()
  @RequireRole('operator')
  @RateLimit(RATE_RULES.reversal)
  async ask(
    @CurrentUserId() operatorId: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body({ schema: reversalRequestSchema }) body: ReversalRequestBody,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReversalRequestView> {
    const { request, replayed } = await this.reversals.request({
      operatorId,
      idempotencyKey: keyOrThrow(rawKey),
      transferId: body.transferId,
      reason: body.reason,
    });
    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return toReversalRequestView(request);
  }

  @Get()
  @RequireRole('operator')
  async list(
    @Query({ schema: reversalListQuerySchema }) query: ReversalListQuery,
  ): Promise<ReversalRequestView[]> {
    return (await this.reversals.list(query.status)).map(toReversalRequestView);
  }

  /** Needs no idempotency key: the request itself is decided once, and the same operator repeating it replays. */
  @Post(':id/approve')
  @HttpCode(200)
  @RequireRole('operator')
  @RateLimit(RATE_RULES.reversal)
  async approve(
    @CurrentUserId() operatorId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ request: ReversalRequestView; reversal: TransferView }> {
    const { request, transfer, replayed } = await this.reversals.approve({
      operatorId,
      requestId: id,
    });
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return {
      request: toReversalRequestView(request),
      reversal: await toTransferView(transfer, this.accounts),
    };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequireRole('operator')
  @RateLimit(RATE_RULES.reversal)
  async reject(
    @CurrentUserId() operatorId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
    @Body({ schema: rejectionSchema }) body: RejectionBody,
  ): Promise<ReversalRequestView> {
    return toReversalRequestView(
      await this.reversals.reject({
        operatorId,
        requestId: id,
        ...(body.note === undefined ? {} : { note: body.note }),
      }),
    );
  }
}
