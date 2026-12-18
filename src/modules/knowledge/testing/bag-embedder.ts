import type { Embedder } from '../types.js';

const SIZE = 64;

const hash = (word: string): number => {
  let h = 0;
  for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) % SIZE;
  return h;
};

/** Test double: words are hashed into a fixed number of buckets. Texts that share words come out similar. */
export class BagEmbedder implements Embedder {
  calls: string[][] = [];

  embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    this.calls.push([...texts]);
    return Promise.resolve(
      texts.map((text) => {
        const v = new Array<number>(SIZE).fill(0);
        for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
          v[hash(word)] = (v[hash(word)] ?? 0) + 1;
        return v;
      }),
    );
  }
}
