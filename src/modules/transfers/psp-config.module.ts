import { Module, type DynamicModule } from '@nestjs/common';
import { PSP_WEBHOOK_SECRET } from './tokens.js';

/** Global module that provides the webhook secret from validated config. */
@Module({})
export class PspConfigModule {
  static forRoot(secret: string): DynamicModule {
    return {
      module: PspConfigModule,
      global: true,
      providers: [{ provide: PSP_WEBHOOK_SECRET, useValue: secret }],
      exports: [PSP_WEBHOOK_SECRET],
    };
  }
}
