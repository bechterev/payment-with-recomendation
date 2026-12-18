import { z } from 'zod';
import { postJson, ProviderError, type FetchLike } from '../assistant/index.js';
import type { Embedder } from './types.js';

export interface OpenAiEmbedderOptions {
  /** For example `http://localhost:11434/v1`. */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly fetch?: FetchLike;
}

const answerSchema = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});

/** Any OpenAI-compatible `POST {baseUrl}/embeddings` (Ollama, vLLM, OpenAI, ...). */
export class OpenAiEmbedder implements Embedder {
  constructor(private readonly options: OpenAiEmbedderOptions) {}

  async embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    if (texts.length === 0) return [];
    const { baseUrl, model, apiKey, timeoutMs = 30_000, fetch: fetchImpl = fetch } = this.options;
    const raw = await postJson(fetchImpl, `${baseUrl.replace(/\/+$/, '')}/embeddings`, {
      headers: apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` },
      body: { model, input: texts },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = answerSchema.safeParse(raw);
    if (!parsed.success) throw new ProviderError('embedding provider answered in an unknown shape');
    const byIndex = [...parsed.data.data].sort((a, b) => a.index - b.index);
    if (
      byIndex.length !== texts.length ||
      byIndex.some((item, position) => item.index !== position)
    ) {
      throw new ProviderError('embedding provider returned the wrong number of vectors');
    }
    return byIndex.map((item) => item.embedding);
  }
}
