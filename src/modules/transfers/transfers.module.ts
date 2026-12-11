import { randomUUID } from 'node:crypto';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { systemClock } from '../../shared/clock.js';
import { DomainExceptionFilter } from './http/domain-exception.filter.js';
import { TransfersController } from './http/transfers.controller.js';
import { AccountService } from './account-service.js';
import { AccountsController } from './http/accounts.controller.js';
import type { AccountRepository, UnitOfWork } from './ports.js';
import { ACCOUNT_REPOSITORY, UNIT_OF_WORK } from './tokens.js';
import { TransferService } from './transfer-service.js';

/** Needs UNIT_OF_WORK and ACCOUNT_REPOSITORY providers from a (global) persistence module. */
@Module({
  controllers: [TransfersController, AccountsController],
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
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
  ],
})
export class TransfersModule {}
