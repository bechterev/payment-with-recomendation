import { modelResponseSchema, type LanguageModel, type ModelResponse } from '../model.js';
import { postJson, ProviderError, type FetchLike } from './http.js';

export interface HttpServiceOptions {
  /** Full URL of the service's completion endpoint. */
  readonly url: string;
  readonly apiKey?: string;
  readonly fetch?: FetchLike;
}

/**
 * Adapter for our own model microservice (for example a Python service in front of a local model).
 *
 * Contract: POST <url> with `{ system, messages, tools, maxOutputTokens }` (the same shapes as the
 * provider-neutral port, see model.ts); answer 200 with `{ content, toolCalls, usage }`.
 */
export const createHttpServiceModel = (options: HttpServiceOptions): LanguageModel => {
  const fetchImpl = options.fetch ?? fetch;
  return {
    complete: async (request): Promise<ModelResponse> => {
      const json = await postJson(fetchImpl, options.url, {
        headers: options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` },
        body: {
          system: request.system,
          messages: request.messages,
          tools: request.tools,
          maxOutputTokens: request.maxOutputTokens,
        },
        signal: request.signal,
      });
      const parsed = modelResponseSchema.safeParse(json);
      if (!parsed.success) throw new ProviderError('unexpected response shape');
      return parsed.data;
    },
  };
};
