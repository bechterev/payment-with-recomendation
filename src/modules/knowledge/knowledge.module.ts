import { Module, type DynamicModule } from '@nestjs/common';
import { systemClock } from '../../shared/clock.js';
import { DocsSearch } from './docs-search.js';
import { OpenAiEmbedder, type OpenAiEmbedderOptions } from './embedder.js';
import { DocsController } from './http/docs.controller.js';
import { loadChunks } from './loader.js';
import type { Embedder } from './types.js';

export interface KnowledgeOptions {
  /** Folder with the markdown documents. */
  readonly dir: string;
  readonly embedding: OpenAiEmbedderOptions;
  readonly minScore: number;
}

/** Operator search over the project's documents. Exists only when an embedding model is configured. */
@Module({})
export class KnowledgeModule {
  static forRoot(options: KnowledgeOptions, embedder?: Embedder): DynamicModule {
    return {
      module: KnowledgeModule,
      controllers: [DocsController],
      providers: [
        {
          provide: DocsSearch,
          useFactory: (): DocsSearch =>
            new DocsSearch({
              load: () => loadChunks(options.dir),
              embedder: embedder ?? new OpenAiEmbedder(options.embedding),
              clock: systemClock,
              minScore: options.minScore,
            }),
        },
      ],
    };
  }
}
