import { Global, Logger, Module, type DynamicModule } from '@nestjs/common';
import { JwksKeySource } from '../auth/jwks.js';
import { httpJwksFetcher } from '../auth/jwks-fetch.js';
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
    rules: Omit<BearerRules, 'clock' | 'revocations' | 'keySource'>,
    options: {
      readonly requireRevocation?: boolean;
      /** Where the issuer publishes its ES256 keys (ADR 0026). */
      readonly jwks?: { readonly url: URL; readonly refreshSeconds: number };
    } = {},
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
          useFactory: (revocations: RevocationStore | undefined) => {
            const log = new Logger('Jwks');
            const keySource =
              options.jwks === undefined
                ? undefined
                : new JwksKeySource({
                    clock: systemClock,
                    refreshSeconds: options.jwks.refreshSeconds,
                    fetchText: httpJwksFetcher(options.jwks.url),
                    report: (outcome, reason) => {
                      if (outcome === 'failed') log.warn(`key refresh failed: ${reason ?? ''}`);
                    },
                  });
            // Load the keys at start-up, so a wrong URL shows in the log at once and not at the first login.
            void keySource?.keys();
            return bearerAuthenticator({
              ...rules,
              clock: systemClock,
              ...(revocations === undefined ? {} : { revocations }),
              ...(keySource === undefined ? {} : { keySource }),
            });
          },
        },
      ],
      exports: [AUTHENTICATOR],
    };
  }
}
