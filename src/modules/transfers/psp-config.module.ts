import { Module, type DynamicModule } from '@nestjs/common';
import { FUNDS_HOLD_ALLOWANCE, FUNDS_HOLD_MS, PSP_WEBHOOK_SECRET } from './tokens.js';

/** Global module that provides the webhook secret and the funds hold from validated config. */
@Module({})
export class PspConfigModule {
  static forRoot(secret: string, fundsHoldSeconds = 0, fundsHoldAllowance = 0n): DynamicModule {
    return {
      module: PspConfigModule,
      global: true,
      providers: [
        { provide: PSP_WEBHOOK_SECRET, useValue: secret },
        { provide: FUNDS_HOLD_MS, useValue: fundsHoldSeconds * 1000 },
        { provide: FUNDS_HOLD_ALLOWANCE, useValue: fundsHoldAllowance },
      ],
      exports: [PSP_WEBHOOK_SECRET, FUNDS_HOLD_MS, FUNDS_HOLD_ALLOWANCE],
    };
  }
}
