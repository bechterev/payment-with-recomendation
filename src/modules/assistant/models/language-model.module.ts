import { Module, type DynamicModule } from '@nestjs/common';
import { LANGUAGE_MODEL } from '../tokens.js';
import { createLanguageModel, type ModelConfig } from './factory.js';

/** Global provider of LANGUAGE_MODEL, built from configuration. */
@Module({})
export class LanguageModelModule {
  static forRoot(config: ModelConfig): DynamicModule {
    return {
      module: LanguageModelModule,
      global: true,
      providers: [{ provide: LANGUAGE_MODEL, useFactory: () => createLanguageModel(config) }],
      exports: [LANGUAGE_MODEL],
    };
  }
}
