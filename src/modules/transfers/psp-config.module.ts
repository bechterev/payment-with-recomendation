import { Module, type DynamicModule } from '@nestjs/common';
import { FUNDS_HOLD_MS, PSP_WEBHOOK_SECRET } from './tokens.js';

/** Global module that provides the webhook secret and the funds hold from validated config. */
@Module({})
export class PspConfigModule {
  static forRoot(secret: string, fundsHoldSeconds = 0): DynamicModule {
    return {
      module: PspConfigModule,
      global: true,
      providers: [
        { provide: PSP_WEBHOOK_SECRET, useValue: secret },
        { provide: FUNDS_HOLD_MS, useValue: fundsHoldSeconds * 1000 },
      ],
      exports: [PSP_WEBHOOK_SECRET, FUNDS_HOLD_MS],
    };
  }
}
