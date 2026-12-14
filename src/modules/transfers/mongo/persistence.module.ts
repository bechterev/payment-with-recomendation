import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { ACCOUNT_REPOSITORY, MONGO_CLIENT, TRANSFER_HISTORY, UNIT_OF_WORK } from '../tokens.js';
import { MongoAccountRepository } from './account-repository.js';
import { backfillAccountNumbers } from './account-numbers.js';
import { createMongoClient } from './client.js';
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
          provide: TRANSFER_HISTORY,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoTransferHistoryRepository =>
            new MongoTransferHistoryRepository(client.db(options.dbName)),
        },
        {
          provide: UNIT_OF_WORK,
          inject: [MONGO_CLIENT],
          useFactory: (client: MongoClient): MongoUnitOfWork =>
            new MongoUnitOfWork(client, client.db(options.dbName)),
        },
      ],
      exports: [UNIT_OF_WORK, ACCOUNT_REPOSITORY, TRANSFER_HISTORY, MONGO_CLIENT],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}
