import { z } from 'zod';
import type {
  ChatMessage,
  LanguageModel,
  ModelRequest,
  ModelResponse,
  ToolCall,
} from '../model.js';
import { estimateTokens, postJson, ProviderError, type FetchLike } from './http.js';

export interface OpenAiCompatibleOptions {
  /** For example `http://localhost:11434/v1` (Ollama) or `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  readonly model: string;
  /** Optional: local servers usually need none. Sent only as a Bearer header. */
  readonly apiKey?: string;
  /** Some newer hosted models want `max_completion_tokens`. */
  readonly maxTokensParam?: 'max_tokens' | 'max_completion_tokens';
  /** Passed as `reasoning_effort` (for example `none` to switch thinking off on models that allow it). */
  readonly reasoningEffort?: string;
  readonly fetch?: FetchLike;
}

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      tool_calls?: {
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

const toMessage = (m: ChatMessage): OpenAiMessage => {
  if (m.role === 'user') return { role: 'user', content: m.content };
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  return {
    role: 'assistant',
    content: m.content,
    ...(m.toolCalls.length === 0
      ? {}
      : {
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: 'function' as const,
            function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
          })),
        }),
  };
};

export const toOpenAiRequest = (
  request: ModelRequest,
  options: Pick<OpenAiCompatibleOptions, 'model' | 'maxTokensParam' | 'reasoningEffort'>,
): Record<string, unknown> => ({
  model: options.model,
  messages: [{ role: 'system', content: request.system }, ...request.messages.map(toMessage)],
  ...(request.tools.length === 0
    ? {}
    : {
        tools: request.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      }),
  ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }),
  [options.maxTokensParam ?? 'max_tokens']: request.maxOutputTokens,
});

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1).optional(),
                function: z.object({
                  name: z.string().min(1),
                  // OpenAI sends a JSON string; some local servers send an object.
                  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
                }),
              }),
            )
            .nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional(),
});

/** Arguments that are not valid JSON are passed on as the raw text: validation rejects them and the model can retry. */
const parseArguments = (raw: string | Record<string, unknown> | undefined): unknown => {
  if (raw === undefined) return {};
  if (typeof raw !== 'string') return raw;
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
};

export const fromOpenAiResponse = (json: unknown, requestBody: unknown): ModelResponse => {
  const parsed = responseSchema.safeParse(json);
  const choice = parsed.success ? parsed.data.choices[0] : undefined;
  if (!parsed.success || !choice) throw new ProviderError('unexpected response shape');
  const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).map((c, index) => ({
    id: c.id ?? `call_${String(index)}`,
    name: c.function.name,
    arguments: parseArguments(c.function.arguments),
  }));
  const content = choice.message.content ?? '';
  const usage = parsed.data.usage
    ? {
        inputTokens: parsed.data.usage.prompt_tokens,
        outputTokens: parsed.data.usage.completion_tokens,
      }
    : {
        // Some local servers report no usage: estimate, so budgets and limits still work.
        inputTokens: estimateTokens(JSON.stringify(requestBody)),
        outputTokens: estimateTokens(content + JSON.stringify(toolCalls)),
      };
  return { content, toolCalls, usage };
};

/** Adapter for any server speaking the OpenAI chat-completions protocol (OpenAI, Ollama, vLLM, llama.cpp, LM Studio...). */
export const createOpenAiCompatibleModel = (options: OpenAiCompatibleOptions): LanguageModel => {
  const fetchImpl = options.fetch ?? fetch;
  const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  return {
    complete: async (request) => {
      const body = toOpenAiRequest(request, options);
      const json = await postJson(fetchImpl, url, {
        headers: options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` },
        body,
        signal: request.signal,
      });
      return fromOpenAiResponse(json, body);
    },
  };
};
