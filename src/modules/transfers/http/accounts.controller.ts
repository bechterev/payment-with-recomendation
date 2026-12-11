import { Body, Controller, Get, Inject, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUserId, FakeAuthGuard } from '../../../shared/http/fake-auth.guard.js';
import { AccountService } from '../account-service.js';
import { toAccountResponse, type AccountResponse } from './account-view.js';
import { accountIdSchema, openWalletSchema } from './schemas.js';

@Controller('accounts')
@UseGuards(FakeAuthGuard)
export class AccountsController {
  constructor(@Inject(AccountService) private readonly accounts: AccountService) {}

  @Post()
  async open(
    @CurrentUserId() ownerId: string,
    @Body({ schema: openWalletSchema }) body: { currency: 'EUR' | 'USD' },
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccountResponse> {
    const { account, created } = await this.accounts.openWallet(ownerId, body.currency);
    response.status(created ? 201 : 200);
    return toAccountResponse(account);
  }

  @Get()
  async list(@CurrentUserId() ownerId: string): Promise<AccountResponse[]> {
    return (await this.accounts.list(ownerId)).map(toAccountResponse);
  }

  @Get(':id')
  async get(
    @CurrentUserId() ownerId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
  ): Promise<AccountResponse> {
    return toAccountResponse(await this.accounts.get(ownerId, id));
  }
}
