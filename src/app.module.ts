import { Module, type DynamicModule } from '@nestjs/common';
import type { AppConfig } from './config.js';
import { AuthModule } from './shared/http/auth.module.js';
import { RevocationModule } from './shared/http/revocation.module.js';
import { ObservabilityModule } from './shared/observability/observability.module.js';
import {
  AssistantModule,
  AssistantMongoModule,
  LanguageModelModule,
} from './modules/assistant/index.js';
import { KnowledgeModule } from './modules/knowledge/index.js';
import {
  MongoPersistenceModule,
  PspConfigModule,
  RiskModule,
  TransfersModule,
} from './modules/transfers/index.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    const { jwks, ...authRules } = config.auth;
    const jwksOption = jwks === undefined ? {} : { jwks };
    return {
      module: AppModule,
      imports: [
        AuthModule.forRoot(authRules, { requireRevocation: true, ...jwksOption }),
        RevocationModule,
        ObservabilityModule.forRoot(),
        MongoPersistenceModule.forRoot({ uri: config.mongoUri, dbName: config.mongoDb }),
        PspConfigModule.forRoot(
          config.pspWebhookSecret,
          config.fundsHoldSeconds,
          config.fundsHoldAllowanceMinor,
          config.kycPolicy,
          config.kycWebhookSecret,
        ),
        TransfersModule,
        // Risk assessment in the shadow: only when asked for (ADR 0027).
        ...(config.risk === undefined
          ? []
          : [RiskModule.forRoot(config.risk.params, config.risk.versions, config.risk.reviewFrom)]),
        // Operator search over the documents: only when an embedding model is configured (ADR 0029).
        ...(config.docs === undefined ? [] : [KnowledgeModule.forRoot(config.docs)]),
        // The assistant (and its routes) exists only when a model is configured.
        ...(config.assistant.model === undefined
          ? []
          : [
              AssistantMongoModule.forRoot(config.mongoDb),
              LanguageModelModule.forRoot(config.assistant.model),
              AssistantModule.register(config.assistant.options),
            ]),
      ],
    };
  }
}
