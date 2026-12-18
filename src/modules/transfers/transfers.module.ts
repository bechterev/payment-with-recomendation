import { randomUUID } from 'node:crypto';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { systemClock } from '../../shared/clock.js';
import { DomainExceptionFilter } from './http/domain-exception.filter.js';
import { TransfersController } from './http/transfers.controller.js';
import { ProfileController } from './http/profile.controller.js';
import { OperatorController, RefundsController } from './http/refunds.controller.js';
import { ChargebackService, RefundService } from './adjustments.js';
import { ReversalRequestService } from './reversal-requests.js';
import { HistoryController } from './http/history.controller.js';
import { RiskCasesController } from './http/risk-cases.controller.js';
import { RiskController } from './http/risk.controller.js';
import { KycWebhookController } from './http/kyc-webhook.controller.js';
import { WebhooksController } from './http/webhooks.controller.js';
import { AccountService } from './account-service.js';
import { AccountsController } from './http/accounts.controller.js';
import { HistoryService } from './history-service.js';
import { KycController } from './http/kyc.controller.js';
import { KycService } from './kyc.js';
import { RiskCaseService } from './risk/cases.js';
import { InMemoryRiskCaseStore, InMemoryRiskStore } from './risk/memory-store.js';
import type { RiskAssessmentStore, RiskCaseStore } from './risk/types.js';
import type {
  AccountRepository,
  KycPolicy,
  TransferHistoryRepository,
  TransferRecord,
  UnitOfWork,
} from './ports.js';
import {
  ACCOUNT_REPOSITORY,
  CLOCK,
  FUNDS_HOLD_ALLOWANCE,
  FUNDS_HOLD_MS,
  KYC_POLICY,
  RISK_ASSESSMENT_STORE,
  RISK_CASE_STORE,
  RISK_OBSERVER,
  TRANSFER_HISTORY,
  UNIT_OF_WORK,
} from './tokens.js';
import { TopUpService } from './topup-service.js';
import { TransferApi } from './transfer-api.js';
import { TransferService } from './transfer-service.js';

/** Needs UNIT_OF_WORK, ACCOUNT_REPOSITORY, TRANSFER_HISTORY and PSP_WEBHOOK_SECRET providers from a (global) persistence module. */
@Module({
  controllers: [
    TransfersController,
    RefundsController,
    OperatorController,
    ProfileController,
    KycController,
    RiskController,
    RiskCasesController,
    AccountsController,
    HistoryController,
    WebhooksController,
    KycWebhookController,
  ],
  providers: [
    {
      provide: TransferService,
      inject: [
        UNIT_OF_WORK,
        { token: FUNDS_HOLD_MS, optional: true },
        { token: FUNDS_HOLD_ALLOWANCE, optional: true },
        { token: KYC_POLICY, optional: true },
        { token: RISK_OBSERVER, optional: true },
      ],
      useFactory: (
        uow: UnitOfWork,
        holdMs: number | undefined,
        holdAllowance: bigint | undefined,
        kyc: KycPolicy | undefined,
        risk: ((transfer: TransferRecord) => Promise<void>) | undefined,
      ): TransferService =>
        new TransferService({
          uow,
          clock: systemClock,
          newId: () => randomUUID(),
          ...(holdMs === undefined ? {} : { holdMs }),
          ...(holdAllowance === undefined ? {} : { holdAllowance }),
          ...(kyc === undefined ? {} : { kyc }),
          ...(risk === undefined ? {} : { onCompleted: risk }),
        }),
    },
    {
      provide: RefundService,
      inject: [UNIT_OF_WORK],
      useFactory: (uow: UnitOfWork): RefundService =>
        new RefundService({ uow, clock: systemClock, newId: () => randomUUID() }),
    },
    {
      provide: ChargebackService,
      inject: [UNIT_OF_WORK],
      useFactory: (uow: UnitOfWork): ChargebackService =>
        new ChargebackService({ uow, clock: systemClock, newId: () => randomUUID() }),
    },
    {
      provide: KycService,
      inject: [UNIT_OF_WORK, { token: KYC_POLICY, optional: true }],
      useFactory: (uow: UnitOfWork, policy: KycPolicy | undefined): KycService =>
        new KycService({
          uow,
          clock: systemClock,
          newId: () => randomUUID(),
          ...(policy === undefined ? {} : { policy }),
        }),
    },
    {
      provide: RiskCaseService,
      inject: [
        { token: RISK_CASE_STORE, optional: true },
        { token: RISK_ASSESSMENT_STORE, optional: true },
      ],
      useFactory: (
        store: RiskCaseStore | undefined,
        assessments: RiskAssessmentStore | undefined,
      ): RiskCaseService =>
        new RiskCaseService({
          store: store ?? new InMemoryRiskCaseStore(),
          clock: systemClock,
          assessments: assessments ?? new InMemoryRiskStore(),
        }),
    },
    {
      provide: ReversalRequestService,
      inject: [UNIT_OF_WORK],
      useFactory: (uow: UnitOfWork): ReversalRequestService =>
        new ReversalRequestService({ uow, clock: systemClock, newId: () => randomUUID() }),
    },
    {
      provide: TransferApi,
      inject: [TransferService, ACCOUNT_REPOSITORY],
      useFactory: (transfers: TransferService, accounts: AccountRepository): TransferApi =>
        new TransferApi({ transfers, accounts }),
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
    {
      provide: HistoryService,
      inject: [ACCOUNT_REPOSITORY, TRANSFER_HISTORY],
      useFactory: (
        accounts: AccountRepository,
        history: TransferHistoryRepository,
      ): HistoryService => new HistoryService({ accounts, history }),
    },
    { provide: CLOCK, useValue: systemClock },
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
  ],
})
export class TransfersModule {}
