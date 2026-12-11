import { randomUUID } from 'node:crypto';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { systemClock } from '../../shared/clock.js';
import { DomainExceptionFilter } from './http/domain-exception.filter.js';
import { TransfersController } from './http/transfers.controller.js';
import { WebhooksController } from './http/webhooks.controller.js';
import { AccountService } from './account-service.js';
import { AccountsController } from './http/accounts.controller.js';
import type { AccountRepository, UnitOfWork } from './ports.js';
import { ACCOUNT_REPOSITORY, CLOCK, UNIT_OF_WORK } from './tokens.js';
import { TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

/** Needs UNIT_OF_WORK, ACCOUNT_REPOSITORY and PSP_WEBHOOK_SECRET providers from a (global) persistence module. */
@Module({
  controllers: [TransfersController, AccountsController, WebhooksController],
  providers: [
    {
      provide: TransferService,
      inject: [UNIT_OF_WORK],
      useFactory: (uow: UnitOfWork): TransferService =>
        new TransferService({ uow, clock: systemClock, newId: () => randomUUID() }),
    },
    {
      provide: AccountService,
      inject: [ACCOUNT_REPOSITORY],
      useFactory: (accounts: AccountRepository): AccountService =>
        new AccountService({ accounts, clock: systemClock, newId: () => randomUUID() }),
    },
    {
      provide: TopUpService,
      inject: [TransferService],
      useFactory: (transfers: TransferService): TopUpService => new TopUpService(transfers),
    },
    { provide: CLOCK, useValue: systemClock },
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
  ],
})
export class TransfersModule {}
