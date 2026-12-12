import { z } from 'zod';
import type {
  ChatMessage,
  LanguageModel,
  ModelRequest,
  ModelResponse,
  ToolCall,
} from '../model.js';
import { postJson, ProviderError, type FetchLike } from './http.js';

export interface AnthropicOptions {
  /** Defaults to https://api.anthropic.com */
  readonly baseUrl?: string;
  readonly model: string;
  readonly apiKey: string;
  /** Sent as the `anthropic-version` header. */
  readonly version?: string;
  readonly fetch?: FetchLike;
}

/** Value shown in the current API reference; override it from configuration if your account needs another. */
export const DEFAULT_ANTHROPIC_VERSION = '2026-10-21';
const DEFAULT_BASE_URL = 'https://api.anthropic.com';

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: true };
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | Block[];
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Our tool messages carry a JSON object with an `error` key when a call failed. */
const isErrorResult = (content: string): boolean => content.startsWith('{"error":');

export const toAnthropicMessages = (messages: readonly ChatMessage[]): AnthropicMessage[] => {
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const blocks: Block[] = [
        ...(m.content === '' ? [] : [{ type: 'text' as const, text: m.content }]),
        ...m.toolCalls.map((c) => ({
          type: 'tool_use' as const,
          id: c.id,
          name: c.name,
          input: asObject(c.arguments),
        })),
      ];
      // The API rejects empty text, and an assistant turn must say something.
      out.push({ role: 'assistant', content: blocks.length === 0 ? '(no content)' : blocks });
    } else {
      const result: Block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.content,
        ...(isErrorResult(m.content) ? { is_error: true as const } : {}),
      };
      // All results for one assistant turn go into ONE user message, results first.
      const last = out.at(-1);
      if (
        last?.role === 'user' &&
        Array.isArray(last.content) &&
        last.content.every((b) => b.type === 'tool_result')
      ) {
        last.content.push(result);
      } else {
        out.push({ role: 'user', content: [result] });
      }
    }
  }
  return out;
};

export const toAnthropicRequest = (
  request: ModelRequest,
  options: Pick<AnthropicOptions, 'model'>,
): Record<string, unknown> => ({
  model: options.model,
  max_tokens: request.maxOutputTokens,
  system: request.system,
  messages: toAnthropicMessages(request.messages),
  ...(request.tools.length === 0
    ? {}
    : {
        tools: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema,
        })),
      }),
});

const responseSchema = z.object({
  content: z.array(z.looseObject({ type: z.string() })),
  usage: z.looseObject({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});
const textBlock = z.object({ type: z.literal('text'), text: z.string() });
const toolUseBlock = z.object({
  type: z.literal('tool_use'),
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.unknown(),
});

export const fromAnthropicResponse = (json: unknown): ModelResponse => {
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new ProviderError('unexpected response shape');
  const { content, usage } = parsed.data;
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const block of content) {
    const asText = textBlock.safeParse(block);
    if (asText.success) {
      text += asText.data.text;
      continue;
    }
    const asTool = toolUseBlock.safeParse(block);
    if (asTool.success) {
      toolCalls.push({
        id: asTool.data.id,
        name: asTool.data.name,
        arguments: asTool.data.input ?? {},
      });
    }
    // Other blocks (thinking, ...) are not part of the answer.
  }
  return {
    content: text,
    toolCalls,
    usage: {
      // Cached input still counts toward our budget: count everything that was read or written.
      inputTokens:
        usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
    },
  };
};

/** Adapter for the Anthropic Messages API, over plain `fetch` (no SDK). */
export const createAnthropicModel = (options: AnthropicOptions): LanguageModel => {
  const fetchImpl = options.fetch ?? fetch;
  const url = `${(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/v1/messages`;
  return {
    complete: async (request) => {
      const json = await postJson(fetchImpl, url, {
        headers: {
          'x-api-key': options.apiKey,
          'anthropic-version': options.version ?? DEFAULT_ANTHROPIC_VERSION,
        },
        body: toAnthropicRequest(request, options),
        signal: request.signal,
      });
      return fromAnthropicResponse(json);
    },
  };
};
