import { Global, Module, type DynamicModule } from '@nestjs/common';
import { REVOCATION_STORE, type RevocationStore } from '../auth/revocation.js';
import { systemClock } from '../clock.js';
import { AUTHENTICATOR } from './auth.guard.js';
import { bearerAuthenticator, type BearerRules } from './bearer-authenticator.js';

@Global()
@Module({})
export class AuthModule {
  /**
   * `requireRevocation`: start only if a revocation store is provided, so a wiring mistake cannot
   * silently switch revocation off. The application sets it; small tests do not need a store.
   */
  static forRoot(
    rules: Omit<BearerRules, 'clock' | 'revocations'>,
    options: { readonly requireRevocation?: boolean } = {},
  ): DynamicModule {
    return {
      module: AuthModule,
      providers: [
        {
          provide: AUTHENTICATOR,
          inject: [
            options.requireRevocation === true
              ? REVOCATION_STORE
              : { token: REVOCATION_STORE, optional: true },
          ],
          useFactory: (revocations: RevocationStore | undefined) =>
            bearerAuthenticator({
              ...rules,
              clock: systemClock,
              ...(revocations === undefined ? {} : { revocations }),
            }),
        },
      ],
      exports: [AUTHENTICATOR],
    };
  }
}
