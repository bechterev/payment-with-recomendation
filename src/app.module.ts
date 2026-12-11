import { Module, type DynamicModule } from '@nestjs/common';
import type { AppConfig } from './config.js';
import {
  MongoPersistenceModule,
  PspConfigModule,
  TransfersModule,
} from './modules/transfers/index.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        MongoPersistenceModule.forRoot({ uri: config.mongoUri, dbName: config.mongoDb }),
        PspConfigModule.forRoot(config.pspWebhookSecret),
        TransfersModule,
      ],
    };
  }
}
