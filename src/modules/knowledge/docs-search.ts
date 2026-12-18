import type { Clock } from '../../shared/clock.js';
import { EmbeddingError, VectorIndex } from './vector-index.js';
import type { DocChunk, DocHit, Embedder } from './types.js';

/** The index is not there and cannot be made right now. */
export class DocsUnavailableError extends Error {}

export interface DocsSearchDeps {
  readonly load: () => Promise<readonly DocChunk[]>;
  readonly embedder: Embedder;
  readonly clock: Clock;
  /** Below this similarity a passage is not an answer. Depends on the embedding model: tune it with `docs:eval`. */
  readonly minScore: number;
  /** After a failed build nobody retries for this long, so a down provider is not hammered. */
  readonly retryAfterMs?: number;
}

/**
 * Finds the passages of the documents that best match a question. The index is built on the first search
 * (once, even for simultaneous searches); a failed build is retried after a pause.
 */
export class DocsSearch {
  private index: Promise<VectorIndex> | undefined;
  private failedAt: number | undefined;

  constructor(private readonly deps: DocsSearchDeps) {}

  private ready(): Promise<VectorIndex> {
    const { retryAfterMs = 30_000 } = this.deps;
    if (this.index !== undefined) return this.index;
    if (
      this.failedAt !== undefined &&
      this.deps.clock.now().getTime() - this.failedAt < retryAfterMs
    ) {
      return Promise.reject(new DocsUnavailableError('the document index could not be built'));
    }
    const building = this.deps
      .load()
      .then((chunks) => VectorIndex.build(chunks, this.deps.embedder))
      .catch((error: unknown) => {
        this.index = undefined;
        this.failedAt = this.deps.clock.now().getTime();
        throw new DocsUnavailableError('the document index could not be built', { cause: error });
      });
    this.index = building;
    return building;
  }

  async search(query: string, limit: number): Promise<DocHit[]> {
    const index = await this.ready();
    try {
      const [vector] = await this.deps.embedder.embed([query]);
      if (vector === undefined) throw new EmbeddingError('no vector for the question');
      return index
        .search(vector, limit, this.deps.minScore)
        .map((hit) => ({ ...hit, score: Math.round(hit.score * 1000) / 1000 }));
    } catch (error) {
      throw new DocsUnavailableError('the question could not be embedded', { cause: error });
    }
  }
}
