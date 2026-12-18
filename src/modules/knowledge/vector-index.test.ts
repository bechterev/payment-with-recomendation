import { describe, expect, it } from 'vitest';
import { BagEmbedder } from './testing/bag-embedder.js';
import type { DocChunk, Embedder } from './types.js';
import { EmbeddingError, normalize, VectorIndex } from './vector-index.js';

const chunk = (id: string, text: string): DocChunk => ({
  id,
  source: 's.md',
  title: 'T',
  heading: '',
  text,
});
const fixed = (vectors: number[][]): Embedder => ({
  embed: (texts) => Promise.resolve(vectors.slice(0, texts.length)),
});

describe('normalize', () => {
  it('scales a vector to length one', () => {
    expect(normalize([3, 4])).toEqual([0.6, 0.8]);
  });
  it.each([[[0, 0]], [[1, Number.NaN]], [[Number.POSITIVE_INFINITY, 1]]])(
    'refuses %j',
    (vector) => {
      expect(() => normalize(vector)).toThrow(EmbeddingError);
    },
  );
});

describe('VectorIndex', () => {
  const embedder = new BagEmbedder();
  const chunks = [
    chunk('a', 'refund of a payment by an operator'),
    chunk('b', 'ledger double entry bookkeeping'),
    chunk('c', 'password rotation of jwt keys'),
  ];

  it('finds the passage that shares the most with the question, best first', async () => {
    const index = await VectorIndex.build(chunks, embedder);
    const [q] = await embedder.embed(['how does a refund of a payment work']);

    const hits = index.search(q ?? [], 3, 0);

    expect(hits[0]?.id).toBe('a');
    expect(hits[0]?.score).toBeGreaterThan(hits[1]?.score ?? 1);
    expect(index.size).toBe(3);
  });
  it('gives a passage that is the question itself a score of one', async () => {
    const index = await VectorIndex.build([chunk('a', 'alpha beta')], fixed([[1, 0]]));

    expect(index.search([2, 0], 5, 0)[0]?.score).toBeCloseTo(1);
  });
  it('drops what is less similar than the minimum, and cuts at the limit', async () => {
    const index = await VectorIndex.build(
      [chunk('a', 'x'), chunk('b', 'y'), chunk('c', 'z')],
      fixed([
        [1, 0],
        [1, 1],
        [0, 1],
      ]),
    );

    expect(index.search([1, 0], 5, 0.5).map((h) => h.id)).toEqual(['a', 'b']);
    expect(index.search([1, 0], 1, 0).map((h) => h.id)).toEqual(['a']);
    expect(index.search([1, 0], 5, 0.99).map((h) => h.id)).toEqual(['a']);
  });
  it('keeps a passage that is exactly as similar as the minimum', async () => {
    const index = await VectorIndex.build([chunk('a', 'x')], fixed([[1, 0]]));

    expect(index.search([1, 0], 5, 1).map((h) => h.id)).toEqual(['a']);
  });
  it('orders equal scores by id so the answer does not wobble', async () => {
    const index = await VectorIndex.build(
      [chunk('b', 'x'), chunk('a', 'y')],
      fixed([
        [1, 0],
        [1, 0],
      ]),
    );

    expect(index.search([1, 0], 5, 0).map((h) => h.id)).toEqual(['a', 'b']);
  });
  it('sends the passages to the provider in batches of 32, with their title', async () => {
    const e = new BagEmbedder();
    const many = Array.from({ length: 70 }, (_, i) => chunk(`c${String(i)}`, `text ${String(i)}`));

    await VectorIndex.build(many, e);

    expect(e.calls.map((c) => c.length)).toEqual([32, 32, 6]);
    expect(e.calls[0]?.[0]).toBe('T\ntext 0');
  });
  it('is empty, and finds nothing, without documents', async () => {
    const index = await VectorIndex.build([], embedder);

    expect(index.size).toBe(0);
    expect(index.dimensions).toBe(0);
  });
  it('refuses vectors that do not fit together', async () => {
    await expect(
      VectorIndex.build(
        [chunk('a', 'x'), chunk('b', 'y')],
        fixed([
          [1, 0],
          [1, 0, 0],
        ]),
      ),
    ).rejects.toThrow(EmbeddingError);
    await expect(VectorIndex.build([chunk('a', 'x')], fixed([]))).rejects.toThrow(EmbeddingError);
    await expect(VectorIndex.build([chunk('a', 'x')], fixed([[0, 0]]))).rejects.toThrow(
      EmbeddingError,
    );
  });
  it('refuses a question vector of another size', async () => {
    const index = await VectorIndex.build([chunk('a', 'x')], fixed([[1, 0]]));

    expect(() => index.search([1, 0, 0], 5, 0)).toThrow(EmbeddingError);
  });
});
