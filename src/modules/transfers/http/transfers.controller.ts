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
import type { TransferRecord } from '../ports.js';
import { formatAccountNumber } from '../account-number.js';
import { TransferApi } from '../transfer-api.js';
import type { AccountRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY } from '../tokens.js';
import { createTransferSchema, idempotencyKeySchema, type CreateTransferBody } from './schemas.js';

export interface TransferView {
  readonly id: string;
  readonly status: string;
  readonly fromAccountId: string;
  /** Public number of the recipient; absent only for provider accounts. */
  readonly toAccountNumber?: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly createdAt: string;
}

const toView = (t: TransferRecord, toNumber: string | undefined): TransferView => ({
  id: t.id,
  status: t.status,
  fromAccountId: t.fromAccountId,
  ...(toNumber === undefined ? {} : { toAccountNumber: formatAccountNumber(toNumber) }),
  amount: { value: t.amount.amount.toString(), currency: t.amount.currency },
  createdAt: t.createdAt.toISOString(),
});

@Controller('transfers')
@UseGuards(AuthGuard)
export class TransfersController {
  constructor(
    @Inject(TransferApi) private readonly transfers: TransferApi,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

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

    const { transfer, replayed } = await this.transfers.send({
      ownerId,
      idempotencyKey: key.data,
      ...body,
    });

    response.status(replayed ? 200 : 201);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    const to = await this.accounts.findById(transfer.toAccountId);
    return toView(transfer, to?.number);
  }
}
