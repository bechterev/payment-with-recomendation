import { Global, Module, type DynamicModule } from '@nestjs/common';
import { systemClock } from '../clock.js';
import { AUTHENTICATOR } from './auth.guard.js';
import { bearerAuthenticator, type BearerRules } from './bearer-authenticator.js';

@Global()
@Module({})
export class AuthModule {
  static forRoot(rules: Omit<BearerRules, 'clock'>): DynamicModule {
    return {
      module: AuthModule,
      providers: [
        { provide: AUTHENTICATOR, useValue: bearerAuthenticator({ ...rules, clock: systemClock }) },
      ],
      exports: [AUTHENTICATOR],
    };
  }
}
