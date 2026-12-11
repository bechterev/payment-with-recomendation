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
import { CurrentUserId, FakeAuthGuard } from '../../../shared/http/fake-auth.guard.js';
import type { TransferRecord } from '../ports.js';
import { TransferService } from '../transfer-service.js';
import { createTransferSchema, idempotencyKeySchema, type CreateTransferBody } from './schemas.js';

export interface TransferView {
  readonly id: string;
  readonly status: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly createdAt: string;
}

const toView = (t: TransferRecord): TransferView => ({
  id: t.id,
  status: t.status,
  fromAccountId: t.fromAccountId,
  toAccountId: t.toAccountId,
  amount: { value: t.amount.amount.toString(), currency: t.amount.currency },
  createdAt: t.createdAt.toISOString(),
});

@Controller('transfers')
@UseGuards(FakeAuthGuard)
export class TransfersController {
  constructor(@Inject(TransferService) private readonly transfers: TransferService) {}

  @Post()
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

    const { transfer, replayed } = await this.transfers.execute({
      ownerId,
      idempotencyKey: key.data,
      ...body,
    });

    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return toView(transfer);
  }
}
