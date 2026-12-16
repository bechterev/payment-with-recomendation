import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Inject,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUserId } from '../../../shared/http/auth.guard.js';
import { TransferApi } from '../transfer-api.js';
import type { AccountRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY } from '../tokens.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { RATE_RULES } from './rate-rules.js';
import { toTransferView, type TransferView } from './transfer-view.js';
import { createTransferSchema, idempotencyKeySchema, type CreateTransferBody } from './schemas.js';

@Controller('transfers')
@UseGuards(AuthGuard, RateLimitGuard)
export class TransfersController {
  constructor(
    @Inject(TransferApi) private readonly transfers: TransferApi,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

  @Post()
  @RateLimit(RATE_RULES.transfer)
  async create(
    @CurrentUserId() ownerId: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body({ schema: createTransferSchema }) body: CreateTransferBody,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TransferView> {
    const key = idempotencyKeySchema.safeParse(rawKey);
    if (!key.success) {
      throw new BadRequestException(
        'Idempotency-Key header is required (1-128 chars of A-Z a-z 0-9 . _ : -)',
      );
    }

    const { transfer, replayed } = await this.transfers.send({
      ownerId,
      idempotencyKey: key.data,
      ...body,
    });

    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return toTransferView(transfer, this.accounts);
  }
}
