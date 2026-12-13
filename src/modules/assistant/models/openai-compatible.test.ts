import { describe, expect, it } from 'vitest';
import type { ModelRequest } from '../model.js';
import type { FetchLike } from './http.js';
import {
  createOpenAiCompatibleModel,
  fromOpenAiResponse,
  toOpenAiRequest,
} from './openai-compatible.js';

const req = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  system: 'sys',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
  maxOutputTokens: 100,
  signal: new AbortController().signal,
  ...over,
});

describe('toOpenAiRequest', () => {
  it('puts the system prompt first and maps every message kind', () => {
    const body = toOpenAiRequest(
      req({
        messages: [
          { role: 'user', content: 'u' },
          {
            role: 'assistant',
            content: 'a',
            toolCalls: [{ id: 'c1', name: 'f', arguments: { x: 1 } }],
          },
          { role: 'tool', toolCallId: 'c1', name: 'f', content: '{"result":1}' },
          { role: 'assistant', content: 'plain', toolCalls: [] },
        ],
      }),
      { model: 'm' },
    );

    expect(body['messages']).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'u' },
      {
        role: 'assistant',
        content: 'a',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"result":1}' },
      { role: 'assistant', content: 'plain' },
    ]);
  });
  it('describes tools as functions with their JSON schema', () => {
    const body = toOpenAiRequest(
      req({ tools: [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }] }),
      { model: 'm' },
    );

    expect(body['tools']).toEqual([
      {
        type: 'function',
        function: { name: 'f', description: 'd', parameters: { type: 'object' } },
      },
    ]);
  });
  it('sends reasoning_effort only when configured', () => {
    expect(toOpenAiRequest(req(), { model: 'm' })).not.toHaveProperty('reasoning_effort');
    expect(toOpenAiRequest(req(), { model: 'm', reasoningEffort: 'none' })).toMatchObject({
      reasoning_effort: 'none',
    });
  });
  it('uses max_tokens by default and max_completion_tokens when asked', () => {
    expect(toOpenAiRequest(req(), { model: 'm' })).toMatchObject({ max_tokens: 100 });
    const alt = toOpenAiRequest(req(), { model: 'm', maxTokensParam: 'max_completion_tokens' });
    expect(alt).toMatchObject({ max_completion_tokens: 100 });
    expect(alt).not.toHaveProperty('max_tokens');
  });
});

describe('fromOpenAiResponse', () => {
  const wrap = (
    message: unknown,
    usage: unknown = { prompt_tokens: 3, completion_tokens: 2 },
  ): unknown => ({
    choices: [{ message }],
    usage,
  });

  it('accepts null content and uses only the first choice', () => {
    const json = { choices: [{ message: { content: null } }, { message: { content: 'second' } }] };

    expect(fromOpenAiResponse(json, {})).toMatchObject({ content: '' });
  });
  it('accepts arguments as an object, as some local servers send them', () => {
    const r = fromOpenAiResponse(
      wrap({ tool_calls: [{ id: 'c', function: { name: 'f', arguments: { a: 1 } } }] }),
      {},
    );

    expect(r.toolCalls).toEqual([{ id: 'c', name: 'f', arguments: { a: 1 } }]);
  });
  it('treats empty or missing arguments as an empty object', () => {
    const r = fromOpenAiResponse(
      wrap({
        tool_calls: [
          { id: 'a', function: { name: 'f', arguments: '' } },
          { id: 'b', function: { name: 'g' } },
        ],
      }),
      {},
    );

    expect(r.toolCalls.map((c) => c.arguments)).toEqual([{}, {}]);
  });
  it('passes malformed JSON arguments on as raw text so validation rejects them and the model can retry', () => {
    const r = fromOpenAiResponse(
      wrap({ tool_calls: [{ id: 'c', function: { name: 'f', arguments: '{"a": ' } }] }),
      {},
    );

    expect(r.toolCalls[0]?.arguments).toBe('{"a": ');
  });
  it('invents ids for servers that omit them', () => {
    const r = fromOpenAiResponse(
      wrap({
        tool_calls: [
          { function: { name: 'f', arguments: '{}' } },
          { function: { name: 'g', arguments: '{}' } },
        ],
      }),
      {},
    );

    expect(r.toolCalls.map((c) => c.id)).toEqual(['call_0', 'call_1']);
  });
  it('rejects an answer without choices', () => {
    expect(() => fromOpenAiResponse({ choices: [] }, {})).toThrow();
  });
});

describe('createOpenAiCompatibleModel', () => {
  const ok = (): Response =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: 'x' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    );

  it('posts to <base>/chat/completions with the key as a Bearer token, tolerating a trailing slash', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const fetchImpl: FetchLike = (url, init) => {
      seen = { url, headers: init.headers as Record<string, string> };
      return Promise.resolve(ok());
    };

    await createOpenAiCompatibleModel({
      baseUrl: 'http://h/v1//',
      model: 'm',
      apiKey: 'k',
      fetch: fetchImpl,
    }).complete(req());

    expect(seen?.url).toBe('http://h/v1/chat/completions');
    expect(seen?.headers['authorization']).toBe('Bearer k');
    expect(seen?.headers['content-type']).toBe('application/json');
  });
  it('sends no Authorization header without a key (local servers)', async () => {
    let headers: Record<string, string> = {};
    const fetchImpl: FetchLike = (_url, init) => {
      headers = init.headers as Record<string, string>;
      return Promise.resolve(ok());
    };

    await createOpenAiCompatibleModel({
      baseUrl: 'http://h/v1',
      model: 'm',
      fetch: fetchImpl,
    }).complete(req());

    expect(headers).not.toHaveProperty('authorization');
  });
});
