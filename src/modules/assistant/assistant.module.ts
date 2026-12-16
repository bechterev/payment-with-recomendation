import { randomUUID } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { systemClock, type Clock } from '../../shared/clock.js';
import {
  ACCOUNT_REPOSITORY,
  AccountService,
  DomainExceptionFilter,
  HistoryService,
  PROFILE_REPOSITORY,
  TRANSFER_HISTORY,
  TransferService,
  UNIT_OF_WORK,
  type AccountRepository,
  type ProfileRepository,
  type UnitOfWork,
  type TransferHistoryRepository,
} from '../transfers/index.js';
import { Agent, DEFAULT_LIMITS } from './agent.js';
import { DraftService, type DraftStore } from './drafts.js';
import { AssistantController } from './http/assistant.controller.js';
import { AssistantExceptionFilter } from './http/assistant-exception.filter.js';
import type { LanguageModel } from './model.js';
import { DEFAULT_ASSISTANT_OPTIONS, type AssistantOptions } from './options.js';
import {
  ASSISTANT_CLOCK,
  ASSISTANT_OPTIONS,
  COUNTER_STORE,
  DRAFT_STORE,
  LANGUAGE_MODEL,
} from './tokens.js';
import { buildTools } from './tools/build-tools.js';
import { UsageLimiter, type CounterStore } from './usage-limiter.js';

/**
 * The assistant. Needs global providers for: UNIT_OF_WORK, ACCOUNT_REPOSITORY, TRANSFER_HISTORY
 * (from the transfers persistence), AUTHENTICATOR (from the global auth module), DRAFT_STORE, COUNTER_STORE (assistant persistence) and
 * LANGUAGE_MODEL (any adapter that implements the provider-neutral port).
 */
@Module({
  controllers: [AssistantController],
  providers: [
    { provide: ASSISTANT_OPTIONS, useValue: DEFAULT_ASSISTANT_OPTIONS },
    { provide: ASSISTANT_CLOCK, useValue: systemClock },
    {
      provide: AccountService,
      inject: [ACCOUNT_REPOSITORY, ASSISTANT_CLOCK],
      useFactory: (accounts: AccountRepository, clock: Clock): AccountService =>
        new AccountService({ accounts, clock, newId: () => randomUUID() }),
    },
    {
      provide: HistoryService,
      inject: [ACCOUNT_REPOSITORY, TRANSFER_HISTORY],
      useFactory: (
        accounts: AccountRepository,
        history: TransferHistoryRepository,
      ): HistoryService => new HistoryService({ accounts, history }),
    },
    {
      provide: TransferService,
      inject: [UNIT_OF_WORK, ASSISTANT_CLOCK],
      useFactory: (uow: UnitOfWork, clock: Clock): TransferService =>
        new TransferService({ uow, clock, newId: () => randomUUID() }),
    },
    {
      provide: DraftService,
      inject: [
        DRAFT_STORE,
        AccountService,
        ACCOUNT_REPOSITORY,
        PROFILE_REPOSITORY,
        TransferService,
        ASSISTANT_CLOCK,
        ASSISTANT_OPTIONS,
      ],
      useFactory: (
        store: DraftStore,
        accounts: AccountService,
        recipients: AccountRepository,
        profiles: ProfileRepository,
        transfers: TransferService,
        clock: Clock,
        options: AssistantOptions,
      ): DraftService =>
        new DraftService({
          store,
          accounts,
          recipients,
          profiles,
          transfers,
          clock,
          newId: () => randomUUID(),
          ttlMs: options.draftTtlMs,
        }),
    },
    {
      provide: Agent,
      inject: [
        LANGUAGE_MODEL,
        AccountService,
        HistoryService,
        DraftService,
        ASSISTANT_CLOCK,
        ASSISTANT_OPTIONS,
      ],
      useFactory: (
        model: LanguageModel,
        accounts: AccountService,
        history: HistoryService,
        drafts: DraftService,
        clock: Clock,
        options: AssistantOptions,
      ): Agent =>
        new Agent({
          model,
          tools: buildTools({ accounts, history, drafts, clock }),
          limits: options.limits,
        }),
    },
    {
      provide: UsageLimiter,
      inject: [COUNTER_STORE, ASSISTANT_CLOCK, ASSISTANT_OPTIONS],
      useFactory: (store: CounterStore, clock: Clock, options: AssistantOptions): UsageLimiter =>
        new UsageLimiter({
          store,
          clock,
          limits: {
            requestsPerMinute: options.requestsPerMinute,
            tokensPerDay: options.tokensPerDay,
            // Reserve the agent's whole-request budget: it can never be exceeded by one request.
            reservePerRequest: options.limits.maxTotalTokens ?? DEFAULT_LIMITS.maxTotalTokens,
          },
        }),
    },
    { provide: APP_FILTER, useClass: AssistantExceptionFilter },
    // Shared mapping of insufficient funds, unknown accounts, etc. (the first matching filter handles an error).
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
  ],
})
export class AssistantModule {
  /** Same module with configured limits; unset values keep their defaults. */
  static register(overrides: Partial<AssistantOptions>): DynamicModule {
    return {
      module: AssistantModule,
      providers: [
        { provide: ASSISTANT_OPTIONS, useValue: { ...DEFAULT_ASSISTANT_OPTIONS, ...overrides } },
      ],
    };
  }
}
