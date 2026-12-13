import { describe, expect, it } from 'vitest';
import type { FetchLike } from './http.js';
import { createLanguageModel, type ModelConfig } from './factory.js';

const request = {
  system: 's',
  messages: [{ role: 'user' as const, content: 'hi' }],
  tools: [],
  maxOutputTokens: 10,
  signal: new AbortController().signal,
};

const bodyFor = (url: string): unknown => {
  if (url.includes('chat/completions'))
    return {
      choices: [{ message: { content: 'x' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    };
  if (url.includes('/v1/messages'))
    return { content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 1, output_tokens: 1 } };
  return { content: 'x', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
};

const record = (): { fetchImpl: FetchLike; urls: string[] } => {
  const urls: string[] = [];
  return {
    urls,
    fetchImpl: (url) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify(bodyFor(url))));
    },
  };
};

describe('createLanguageModel', () => {
  it.each<[ModelConfig, string]>([
    [
      { provider: 'openai-compatible', baseUrl: 'http://h/v1', model: 'm' },
      'http://h/v1/chat/completions',
    ],
    [{ provider: 'anthropic', apiKey: 'k', model: 'm' }, 'https://api.anthropic.com/v1/messages'],
    [{ provider: 'http', baseUrl: 'http://svc/complete' }, 'http://svc/complete'],
  ])('builds the adapter for %j', async (config, expectedUrl) => {
    const { fetchImpl, urls } = record();

    await createLanguageModel(config, fetchImpl).complete(request);

    expect(urls).toEqual([expectedUrl]);
  });
  it('passes the Anthropic version override through', async () => {
    let version = '';
    const fetchImpl: FetchLike = (_u, init) => {
      version = (init.headers as Record<string, string>)['anthropic-version'] ?? '';
      return Promise.resolve(
        new Response(JSON.stringify({ content: [], usage: { input_tokens: 1, output_tokens: 1 } })),
      );
    };

    await createLanguageModel(
      { provider: 'anthropic', apiKey: 'k', model: 'm', anthropicVersion: '2099-01-01' },
      fetchImpl,
    ).complete(request);

    expect(version).toBe('2099-01-01');
  });
  it('passes the reasoning effort to an OpenAI-compatible server', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl: FetchLike = (url, init) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      return Promise.resolve(new Response(JSON.stringify(bodyFor(url))));
    };

    await createLanguageModel(
      {
        provider: 'openai-compatible',
        baseUrl: 'http://h/v1',
        model: 'm',
        reasoningEffort: 'none',
      },
      fetchImpl,
    ).complete(request);

    expect(body['reasoning_effort']).toBe('none');
  });
});
