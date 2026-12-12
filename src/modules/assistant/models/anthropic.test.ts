import { describe, expect, it } from 'vitest';
import type { ModelRequest } from '../model.js';
import {
  createAnthropicModel,
  DEFAULT_ANTHROPIC_VERSION,
  fromAnthropicResponse,
  toAnthropicMessages,
  toAnthropicRequest,
} from './anthropic.js';
import type { FetchLike } from './http.js';

const req = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  system: 'sys',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
  maxOutputTokens: 100,
  signal: new AbortController().signal,
  ...over,
});

describe('toAnthropicMessages', () => {
  it('turns an assistant turn into text plus tool_use blocks', () => {
    const out = toAnthropicMessages([
      {
        role: 'assistant',
        content: 'Looking.',
        toolCalls: [{ id: 'c1', name: 'f', arguments: { a: 1 } }],
      },
    ]);

    expect(out).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', id: 'c1', name: 'f', input: { a: 1 } },
        ],
      },
    ]);
  });
  it('omits empty text, and never sends an empty assistant turn', () => {
    const withTool = toAnthropicMessages([
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'f', arguments: {} }] },
    ]);
    const empty = toAnthropicMessages([{ role: 'assistant', content: '', toolCalls: [] }]);

    expect(withTool[0]?.content).toEqual([{ type: 'tool_use', id: 'c1', name: 'f', input: {} }]);
    expect(empty[0]?.content).toBe('(no content)');
  });
  it('sends an object input even when the model’s arguments were not an object', () => {
    const out = toAnthropicMessages([
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'a', name: 'f', arguments: 'raw text' },
          { id: 'b', name: 'f', arguments: null },
          { id: 'c', name: 'f', arguments: [1] },
        ],
      },
    ]);

    expect((out[0]?.content as { input: unknown }[]).map((b) => b.input)).toEqual([{}, {}, {}]);
  });
  it('groups all results of one assistant turn into a single user message, in order', () => {
    const out = toAnthropicMessages([
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'f', arguments: {} },
          { id: 'c2', name: 'g', arguments: {} },
        ],
      },
      { role: 'tool', toolCallId: 'c1', name: 'f', content: '{"result":1}' },
      { role: 'tool', toolCallId: 'c2', name: 'g', content: '{"result":2}' },
    ]);

    expect(out).toHaveLength(3);
    expect(out[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'c1', content: '{"result":1}' },
        { type: 'tool_result', tool_use_id: 'c2', content: '{"result":2}' },
      ],
    });
  });
  it('marks failed calls with is_error and leaves successful ones unmarked', () => {
    const out = toAnthropicMessages([
      { role: 'tool', toolCallId: 'c1', name: 'f', content: '{"error":"account_not_found"}' },
      {
        role: 'tool',
        toolCallId: 'c2',
        name: 'f',
        content: '{"result":{"error":"not at top level"}}',
      },
    ]);

    expect(out[0]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'c1',
        content: '{"error":"account_not_found"}',
        is_error: true,
      },
      {
        type: 'tool_result',
        tool_use_id: 'c2',
        content: '{"result":{"error":"not at top level"}}',
      },
    ]);
  });
  it('does not merge a plain user message into a results message', () => {
    const out = toAnthropicMessages([
      { role: 'tool', toolCallId: 'c1', name: 'f', content: '{"result":1}' },
      { role: 'user', content: 'next question' },
    ]);

    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ role: 'user', content: 'next question' });
  });
});

describe('toAnthropicRequest', () => {
  it('uses the top-level system field, max_tokens and input_schema', () => {
    const body = toAnthropicRequest(
      req({ tools: [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }] }),
      { model: 'claude-x' },
    );

    expect(body).toMatchObject({
      model: 'claude-x',
      max_tokens: 100,
      system: 'sys',
      tools: [{ name: 'f', description: 'd', input_schema: { type: 'object' } }],
    });
    expect(JSON.stringify(body['messages'])).not.toContain('"system"');
  });
});

describe('fromAnthropicResponse', () => {
  const usage = { input_tokens: 10, output_tokens: 5 };

  it('joins text blocks and ignores blocks that are not part of the answer', () => {
    const r = fromAnthropicResponse({
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'A' },
        { type: 'text', text: 'B' },
      ],
      usage,
    });

    expect(r.content).toBe('AB');
    expect(r.toolCalls).toEqual([]);
  });
  it('counts cached input tokens toward the budget', () => {
    const r = fromAnthropicResponse({
      content: [],
      usage: { ...usage, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 },
    });

    expect(r.usage).toEqual({ inputTokens: 1110, outputTokens: 5 });
  });
  it('accepts null cache counters', () => {
    const r = fromAnthropicResponse({
      content: [],
      usage: { ...usage, cache_creation_input_tokens: null, cache_read_input_tokens: null },
    });

    expect(r.usage.inputTokens).toBe(10);
  });
  it('skips a malformed tool_use block instead of inventing a call', () => {
    const r = fromAnthropicResponse({ content: [{ type: 'tool_use', name: 'f' }], usage });

    expect(r.toolCalls).toEqual([]);
  });
});

describe('createAnthropicModel', () => {
  const ok = (): Response =>
    new Response(
      JSON.stringify({
        content: [{ type: 'text', text: 'x' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  const spy = (): {
    fetchImpl: FetchLike;
    seen: { url: string; headers: Record<string, string> };
  } => {
    const seen = { url: '', headers: {} as Record<string, string> };
    return {
      seen,
      fetchImpl: (url, init) => {
        seen.url = url;
        seen.headers = init.headers as Record<string, string>;
        return Promise.resolve(ok());
      },
    };
  };

  it('posts to /v1/messages with the key and version headers', async () => {
    const { fetchImpl, seen } = spy();

    await createAnthropicModel({ model: 'm', apiKey: 'k', fetch: fetchImpl }).complete(req());

    expect(seen.url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen.headers['x-api-key']).toBe('k');
    expect(seen.headers['anthropic-version']).toBe(DEFAULT_ANTHROPIC_VERSION);
    expect(seen.headers['content-type']).toBe('application/json');
    expect(seen.headers).not.toHaveProperty('authorization');
  });
  it('lets configuration change the base URL and the API version', async () => {
    const { fetchImpl, seen } = spy();

    await createAnthropicModel({
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://proxy.test/',
      version: '2099-01-01',
      fetch: fetchImpl,
    }).complete(req());

    expect(seen.url).toBe('https://proxy.test/v1/messages');
    expect(seen.headers['anthropic-version']).toBe('2099-01-01');
  });
});
