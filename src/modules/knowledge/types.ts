/** A passage of a document, small enough to be read on its own. */
export interface DocChunk {
  /** Stable across runs: the file and the section it comes from. */
  readonly id: string;
  /** Path of the file inside the documents folder, with `/` as separator. */
  readonly source: string;
  /** The document's own title (its first `# ` line, else the file name). */
  readonly title: string;
  /** The section it belongs to, for example `Decision`. Empty before the first section. */
  readonly heading: string;
  readonly text: string;
}

export interface DocHit extends DocChunk {
  /** Cosine similarity, 0..1 for the vectors that count. */
  readonly score: number;
}

export interface Embedder {
  /** One vector per text, in the same order. Throws when the provider cannot answer. */
  embed(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export interface DocFile {
  readonly path: string;
  readonly text: string;
}
