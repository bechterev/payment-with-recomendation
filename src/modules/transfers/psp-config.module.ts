import { Module, type DynamicModule } from '@nestjs/common';
import type { KycPolicy } from './ports.js';
import { FUNDS_HOLD_ALLOWANCE, FUNDS_HOLD_MS, KYC_POLICY, PSP_WEBHOOK_SECRET } from './tokens.js';

/** Global module that provides the webhook secret and the funds hold from validated config. */
@Module({})
export class PspConfigModule {
  static forRoot(
    secret: string,
    fundsHoldSeconds = 0,
    fundsHoldAllowance = 0n,
    kycPolicy?: KycPolicy,
  ): DynamicModule {
    return {
      module: PspConfigModule,
      global: true,
      providers: [
        { provide: PSP_WEBHOOK_SECRET, useValue: secret },
        { provide: FUNDS_HOLD_MS, useValue: fundsHoldSeconds * 1000 },
        { provide: FUNDS_HOLD_ALLOWANCE, useValue: fundsHoldAllowance },
        // Without a policy the token is not provided at all, and nobody is limited.
        ...(kycPolicy === undefined ? [] : [{ provide: KYC_POLICY, useValue: kycPolicy }]),
      ],
      exports: [
        PSP_WEBHOOK_SECRET,
        FUNDS_HOLD_MS,
        FUNDS_HOLD_ALLOWANCE,
        ...(kycPolicy === undefined ? [] : [KYC_POLICY]),
      ],
    };
  }
}
