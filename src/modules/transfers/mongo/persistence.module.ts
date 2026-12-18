import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { systemClock } from '../../../shared/clock.js';
import { READINESS_CHECK } from '../../../shared/observability/tokens.js';
import { MongoRevocationStore } from '../../../shared/auth/mongo/revocation-store.js';
import { REVOCATION_STORE } from '../../../shared/auth/revocation.js';
import { RATE_LIMITER } from '../../../shared/rate-limit/tokens.js';
import {
  ensureRateLimitIndexes,
  MongoRateLimiter,
} from '../../../shared/rate-limit/mongo/rate-limiter.js';
import { mongoReadiness } from './readiness.js';
import {
  ACCOUNT_REPOSITORY,
  MONGO_CLIENT,
  PROFILE_REPOSITORY,
  RISK_ASSESSMENT_STORE,
  RISK_CASE_STORE,
  TRANSFER_HISTORY,
  UNIT_OF_WORK,
} from '../tokens.js';
import { MongoAccountRepository } from './account-repository.js';
import { backfillAccountNumbers } from './account-numbers.js';
import { createMongoClient } from './client.js';
import { MongoRiskAssessmentStore, MongoRiskCaseStore } from '../risk/mongo/risk-store.js';
import { MongoProfileRepository } from './profile-repository.js';
import { MongoTransferHistoryRepository } from './history-repository.js';
import { ensureIndexes } from './indexes.js';
import { ensurePspAccounts } from './psp-accounts.js';
import { MongoUnitOfWork } from './unit-of-work.js';

export interface MongoPersistenceOptions {
  readonly uri: string;
  readonly dbName: string;
}

/** Global persistence module: connects, creates indexes, provides UNIT_OF_WORK, closes on shutdown. */
@Module({})
export class MongoPersistenceModule implements OnApplicationShutdown {
  constructor(@Inject(MONGO_CLIENT) private readonly client: MongoClient) {}

  static forRoot(options: MongoPersistenceOptions): DynamicModule {
    return {
      module: MongoPersistenceModule,
      global: true,
      providers: [
        {
          provide: MONGO_CLIENT,
          useFactory: async (): Promise<MongoClient> => {
            const client = createMongoClient(options.uri);
            await client.connect();
            await ensureIndexes(client.db(options.dbName));
            await ensureRateLimitIndexes(client.db(options.dbName));
            await backfillAccountNumbers(client.db(options.dbName));
            await ensurePspAccounts(client.db(options.dbName));
            return client;
          },
        },
        {
          provide: ACCOUNT_REPOSITORY,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoAccountRepository =>
            new MongoAccountRepository(client.db(options.dbName)),
        },
        {
          provide: RATE_LIMITER,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoRateLimiter =>
            new MongoRateLimiter(client.db(options.dbName), systemClock),
        },
        {
          provide: REVOCATION_STORE,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoRevocationStore =>
            new MongoRevocationStore(client.db(options.dbName)),
        },
        {
          provide: READINESS_CHECK,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): (() => Promise<boolean>) =>
            mongoReadiness(client.db(options.dbName)),
        },
        {
          provide: PROFILE_REPOSITORY,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoProfileRepository =>
            new MongoProfileRepository(client.db(options.dbName), systemClock),
        },
        {
          provide: TRANSFER_HISTORY,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoTransferHistoryRepository =>
            new MongoTransferHistoryRepository(client.db(options.dbName)),
        },
        {
          provide: RISK_ASSESSMENT_STORE,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoRiskAssessmentStore =>
            new MongoRiskAssessmentStore(client.db(options.dbName)),
        },
        {
          provide: RISK_CASE_STORE,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoRiskCaseStore =>
            new MongoRiskCaseStore(client.db(options.dbName)),
        },
        {
          provide: UNIT_OF_WORK,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoUnitOfWork =>
            new MongoUnitOfWork(client, client.db(options.dbName)),
        },
      ],
      exports: [
        UNIT_OF_WORK,
        ACCOUNT_REPOSITORY,
        TRANSFER_HISTORY,
        RISK_ASSESSMENT_STORE,
        RISK_CASE_STORE,
        PROFILE_REPOSITORY,
        READINESS_CHECK,
        RATE_LIMITER,
        REVOCATION_STORE,
        MONGO_CLIENT,
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}
