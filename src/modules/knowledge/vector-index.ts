import { embeddingText } from './chunker.js';
import type { DocChunk, DocHit, Embedder } from './types.js';

const BATCH = 32;

/** The provider returned something no search can use. */
export class EmbeddingError extends Error {}

export const normalize = (vector: readonly number[]): number[] => {
  let sum = 0;
  for (const x of vector) {
    if (!Number.isFinite(x))
      throw new EmbeddingError('a vector holds a value that is not a number');
    sum += x * x;
  }
  if (sum === 0) throw new EmbeddingError('a vector is all zeros');
  const length = Math.sqrt(sum);
  return vector.map((x) => x / length);
};

/**
 * All passages and their vectors, in memory. A few hundred passages are a few hundred comparisons per
 * search; there is no need for a vector database at this size (ADR 0029).
 */
export class VectorIndex {
  private constructor(
    private readonly entries: readonly { readonly chunk: DocChunk; readonly vector: number[] }[],
    readonly dimensions: number,
  ) {}

  static async build(chunks: readonly DocChunk[], embedder: Embedder): Promise<VectorIndex> {
    const entries: { chunk: DocChunk; vector: number[] }[] = [];
    for (let at = 0; at < chunks.length; at += BATCH) {
      const batch = chunks.slice(at, at + BATCH);
      const vectors = await embedder.embed(batch.map(embeddingText));
      if (vectors.length !== batch.length) throw new EmbeddingError('wrong number of vectors');
      batch.forEach((chunk, i) => {
        entries.push({ chunk, vector: normalize(vectors[i] ?? []) });
      });
    }
    const dimensions = entries[0]?.vector.length ?? 0;
    if (entries.some((e) => e.vector.length !== dimensions)) {
      throw new EmbeddingError('vectors of different sizes');
    }
    return new VectorIndex(entries, dimensions);
  }

  get size(): number {
    return this.entries.length;
  }

  /** The best passages, most similar first, at least `minScore` similar, at most `limit`. */
  search(query: readonly number[], limit: number, minScore: number): DocHit[] {
    const q = normalize(query);
    if (q.length !== this.dimensions) throw new EmbeddingError('the query vector has another size');
    return this.entries
      .map(({ chunk, vector }) => ({
        ...chunk,
        score: vector.reduce((sum, x, i) => sum + x * (q[i] ?? 0), 0),
      }))
      .filter((hit) => hit.score >= minScore)
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      .slice(0, limit);
  }
}
