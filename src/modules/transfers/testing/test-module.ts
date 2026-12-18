import { Module, type DynamicModule } from '@nestjs/common';
import {
  ACCOUNT_REPOSITORY,
  FUNDS_HOLD_MS,
  KYC_POLICY,
  PROFILE_REPOSITORY,
  PSP_WEBHOOK_SECRET,
  TRANSFER_HISTORY,
  UNIT_OF_WORK,
} from '../tokens.js';
import { AUTHENTICATOR } from '../../../shared/http/auth.guard.js';
import { headerAuthenticator } from '../../../shared/http/testing/header-authenticator.js';
import { systemClock } from '../../../shared/clock.js';
import { MetricsRegistry } from '../../../shared/observability/registry.js';
import { InMemoryRateLimiter } from '../../../shared/rate-limit/limiter.js';
import { RATE_LIMITER } from '../../../shared/rate-limit/tokens.js';
import type { KycPolicy } from '../ports.js';
import type { InMemoryStore } from './in-memory.js';

export const TEST_PSP_SECRET = 'test-secret-0123456789';

@Module({})
class TestPersistenceModule {}

/** Global module standing in for the Mongo persistence and PSP config modules in HTTP tests. */
export const persistence = (
  store: InMemoryStore,
  options: { readonly fundsHoldMs?: number; readonly kycPolicy?: KycPolicy } = {},
): DynamicModule => ({
  module: TestPersistenceModule,
  global: true,
  providers: [
    { provide: UNIT_OF_WORK, useValue: store.uow },
    { provide: ACCOUNT_REPOSITORY, useValue: store.accounts },
    { provide: TRANSFER_HISTORY, useValue: store.history },
    { provide: PROFILE_REPOSITORY, useValue: store.profiles },
    { provide: PSP_WEBHOOK_SECRET, useValue: TEST_PSP_SECRET },
    { provide: FUNDS_HOLD_MS, useValue: options.fundsHoldMs ?? 0 },
    ...(options.kycPolicy === undefined
      ? []
      : [{ provide: KYC_POLICY, useValue: options.kycPolicy }]),
    { provide: AUTHENTICATOR, useValue: headerAuthenticator },
    { provide: RATE_LIMITER, useValue: new InMemoryRateLimiter(systemClock) },
    { provide: MetricsRegistry, useValue: new MetricsRegistry() },
  ],
  exports: [
    UNIT_OF_WORK,
    ACCOUNT_REPOSITORY,
    TRANSFER_HISTORY,
    PROFILE_REPOSITORY,
    PSP_WEBHOOK_SECRET,
    FUNDS_HOLD_MS,
    ...(options.kycPolicy === undefined ? [] : [KYC_POLICY]),
    AUTHENTICATOR,
    RATE_LIMITER,
    MetricsRegistry,
  ],
});
