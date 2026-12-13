import { createAnthropicModel } from './anthropic.js';
import { createHttpServiceModel } from './http-service.js';
import type { FetchLike } from './http.js';
import { createOpenAiCompatibleModel } from './openai-compatible.js';
import type { LanguageModel } from '../model.js';

/** Which model the assistant talks to. Chosen by configuration only; no code depends on a provider. */
export type ModelConfig =
  | {
      readonly provider: 'openai-compatible';
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey?: string;
      readonly reasoningEffort?: string;
    }
  | {
      readonly provider: 'anthropic';
      readonly model: string;
      readonly apiKey: string;
      readonly baseUrl?: string;
      readonly anthropicVersion?: string;
    }
  | {
      readonly provider: 'http';
      /** Full URL of the service's completion endpoint (see http-service.ts for the contract). */
      readonly baseUrl: string;
      readonly apiKey?: string;
    };

export const createLanguageModel = (config: ModelConfig, fetchImpl?: FetchLike): LanguageModel => {
  const fetchOption = fetchImpl === undefined ? {} : { fetch: fetchImpl };
  switch (config.provider) {
    case 'openai-compatible':
      return createOpenAiCompatibleModel({
        baseUrl: config.baseUrl,
        model: config.model,
        ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
        ...(config.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: config.reasoningEffort }),
        ...fetchOption,
      });
    case 'anthropic':
      return createAnthropicModel({
        model: config.model,
        apiKey: config.apiKey,
        ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
        ...(config.anthropicVersion === undefined ? {} : { version: config.anthropicVersion }),
        ...fetchOption,
      });
    case 'http':
      return createHttpServiceModel({
        url: config.baseUrl,
        ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
        ...fetchOption,
      });
  }
};
