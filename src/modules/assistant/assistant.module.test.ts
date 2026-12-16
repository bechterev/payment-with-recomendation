import { Module, type DynamicModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { InMemoryRateLimiter } from '../../shared/rate-limit/limiter.js';
import { RATE_LIMITER } from '../../shared/rate-limit/tokens.js';
import { systemClock } from '../../shared/clock.js';
import { AUTHENTICATOR } from '../../shared/http/auth.guard.js';
import { headerAuthenticator } from '../../shared/http/testing/header-authenticator.js';
import {
  ACCOUNT_REPOSITORY,
  PROFILE_REPOSITORY,
  InMemoryStore,
  TRANSFER_HISTORY,
  UNIT_OF_WORK,
} from '../transfers/index.js';
import { AssistantModule } from './assistant.module.js';
import { DEFAULT_ASSISTANT_OPTIONS, type AssistantOptions } from './options.js';
import { InMemoryCounterStore } from './testing/in-memory-counters.js';
import { InMemoryDraftStore } from './testing/in-memory-drafts.js';
import { ScriptedModel } from './testing/scripted-model.js';
import { ASSISTANT_OPTIONS, COUNTER_STORE, DRAFT_STORE, LANGUAGE_MODEL } from './tokens.js';

@Module({})
class StoresModule {}

const optionsOf = async (
  module: DynamicModule | typeof AssistantModule,
): Promise<AssistantOptions> => {
  const store = new InMemoryStore();
  const stores: DynamicModule = {
    module: StoresModule,
    global: true,
    providers: [
      { provide: UNIT_OF_WORK, useValue: store.uow },
      { provide: ACCOUNT_REPOSITORY, useValue: store.accounts },
      { provide: TRANSFER_HISTORY, useValue: store.history },
      { provide: PROFILE_REPOSITORY, useValue: store.profiles },
      { provide: DRAFT_STORE, useValue: new InMemoryDraftStore() },
      { provide: COUNTER_STORE, useValue: new InMemoryCounterStore() },
      { provide: LANGUAGE_MODEL, useValue: new ScriptedModel([]) },
      { provide: AUTHENTICATOR, useValue: headerAuthenticator },
      { provide: RATE_LIMITER, useValue: new InMemoryRateLimiter(systemClock) },
    ],
    exports: [
      UNIT_OF_WORK,
      ACCOUNT_REPOSITORY,
      TRANSFER_HISTORY,
      PROFILE_REPOSITORY,
      DRAFT_STORE,
      COUNTER_STORE,
      LANGUAGE_MODEL,
      AUTHENTICATOR,
      RATE_LIMITER,
    ],
  };
  const ref = await Test.createTestingModule({ imports: [stores, module] }).compile();
  const options = ref.get<AssistantOptions>(ASSISTANT_OPTIONS, { strict: false });
  await ref.close();
  return options;
};

describe('AssistantModule.register', () => {
  it('uses the defaults when nothing is configured', async () => {
    expect(await optionsOf(AssistantModule.register({}))).toEqual(DEFAULT_ASSISTANT_OPTIONS);
  });
  it('overrides only what is configured', async () => {
    expect(await optionsOf(AssistantModule.register({ requestsPerMinute: 3 }))).toEqual({
      ...DEFAULT_ASSISTANT_OPTIONS,
      requestsPerMinute: 3,
    });
    expect(await optionsOf(AssistantModule.register({ tokensPerDay: 9000 }))).toEqual({
      ...DEFAULT_ASSISTANT_OPTIONS,
      tokensPerDay: 9000,
    });
  });
  it('passes agent limits and the draft lifetime through', async () => {
    const options = await optionsOf(
      AssistantModule.register({ limits: { maxSteps: 2 }, draftTtlMs: 5000 }),
    );

    expect(options).toEqual({
      ...DEFAULT_ASSISTANT_OPTIONS,
      limits: { maxSteps: 2 },
      draftTtlMs: 5000,
    });
  });
});
