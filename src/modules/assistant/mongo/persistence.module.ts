import { Module, type DynamicModule } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { MONGO_CLIENT } from '../../transfers/index.js';
import { COUNTER_STORE, DRAFT_STORE } from '../tokens.js';
import { MongoCounterStore } from './counter-store.js';
import { MongoDraftStore } from './draft-store.js';
import { ensureAssistantIndexes } from './indexes.js';

/** Global module: the assistant's drafts and usage counters live in the same Mongo database. */
@Module({})
export class AssistantMongoModule {
  static forRoot(dbName: string): DynamicModule {
    return {
      module: AssistantMongoModule,
      global: true,
      providers: [
        {
          provide: DRAFT_STORE,
          inject: [MONGO_CLIENT],
          useFactory: async (client: MongoClient): Promise<MongoDraftStore> => {
            await ensureAssistantIndexes(client.db(dbName));
            return new MongoDraftStore(client.db(dbName));
          },
        },
        {
          provide: COUNTER_STORE,
          inject: [MONGO_CLIENT],
          useFactory: async (client: MongoClient): Promise<MongoCounterStore> => {
            await ensureAssistantIndexes(client.db(dbName));
            return new MongoCounterStore(client.db(dbName));
          },
        },
      ],
      exports: [DRAFT_STORE, COUNTER_STORE],
    };
  }
}
