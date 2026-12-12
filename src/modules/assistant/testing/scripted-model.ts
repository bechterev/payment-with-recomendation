import type { LanguageModel, ModelRequest, ModelResponse, ToolCall } from '../model.js';

export type Step =
  ModelResponse | ((request: ModelRequest) => ModelResponse | Promise<ModelResponse>);

/** Deterministic stand-in for a real model: replays a script and records every request it receives. */
export class ScriptedModel implements LanguageModel {
  readonly requests: ModelRequest[] = [];
  private index = 0;

  constructor(private readonly script: readonly Step[]) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const step = this.script[this.index];
    this.index += 1;
    if (step === undefined)
      throw new Error('ScriptedModel: script exhausted (unexpected extra model call)');
    return typeof step === 'function' ? step(request) : step;
  }
}

const usage = { inputTokens: 100, outputTokens: 20 };

export const say = (content: string, over: Partial<ModelResponse> = {}): ModelResponse => ({
  content,
  toolCalls: [],
  usage,
  ...over,
});

export const call = (id: string, name: string, args: unknown): ToolCall => ({
  id,
  name,
  arguments: args,
});

export const callTools = (...toolCalls: ToolCall[]): ModelResponse => ({
  content: '',
  toolCalls,
  usage,
});
