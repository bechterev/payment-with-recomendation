import { z } from 'zod';

/**
 * Provider-neutral contract for a chat model with tool calling.
 *
 * Nothing here knows Anthropic, OpenAI or a local runtime: an adapter translates this shape to its
 * provider (or to a separate model microservice over HTTP). The agent only ever talks to this port,
 * and it validates every response, because an adapter or a remote service can return garbage.
 */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

export type ChatMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls: readonly ToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly name: string;
      /** JSON text produced by our code. It is data for the model, never instructions. */
      readonly content: string;
    };

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema (object) of the arguments. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ModelRequest {
  readonly system: string;
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolSpec[];
  /** Hard cap for the generated tokens of this call. */
  readonly maxOutputTokens: number;
  /** Aborted when the call exceeds its time budget; adapters should stop work. */
  readonly signal: AbortSignal;
}

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ModelResponse {
  /** Final text, or any text accompanying tool calls. */
  readonly content: string;
  readonly toolCalls: readonly ToolCall[];
  readonly usage: ModelUsage;
}

export interface LanguageModel {
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/** At most this many tool calls are accepted in one model response. */
export const MAX_TOOL_CALLS_PER_RESPONSE = 8;

export const modelResponseSchema = z.object({
  content: z.string().max(100_000),
  toolCalls: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(64),
        arguments: z.unknown(),
      }),
    )
    .max(MAX_TOOL_CALLS_PER_RESPONSE),
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }),
});
