import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../assistant/index.js';
import { ProviderError } from '../assistant/index.js';
import { OpenAiEmbedder } from './embedder.js';

const answer =
  (body: unknown, status = 200): FetchLike =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('OpenAiEmbedder', () => {
  it('asks /embeddings for the texts and returns the vectors in the order of the texts', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const embedder = new OpenAiEmbedder({
      baseUrl: 'http://localhost:11434/v1/',
      model: 'nomic',
      apiKey: 'k',
      fetch: (url, init) => {
        seen.push({ url, init });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [
                { index: 1, embedding: [0, 1] },
                { index: 0, embedding: [1, 0] },
              ],
            }),
          ),
        );
      },
    });

    expect(await embedder.embed(['a', 'b'])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(seen[0]?.url).toBe('http://localhost:11434/v1/embeddings');
    expect(JSON.parse(seen[0]?.init.body as string)).toEqual({ model: 'nomic', input: ['a', 'b'] });
    expect((seen[0]?.init.headers as Record<string, string>)['authorization']).toBe('Bearer k');
  });
  it('sends no key when there is none, and calls nothing for no texts', async () => {
    let headers: Record<string, string> = {};
    const embedder = new OpenAiEmbedder({
      baseUrl: 'http://x/v1',
      model: 'm',
      fetch: (_url, init) => {
        headers = init.headers as Record<string, string>;
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ index: 0, embedding: [1] }] })),
        );
      },
    });

    expect(await embedder.embed([])).toEqual([]);
    await embedder.embed(['a']);

    expect(Object.keys(headers)).not.toContain('authorization');
  });
  it.each([
    ['an unknown shape', { nope: 1 }],
    ['too few vectors', { data: [{ index: 0, embedding: [1] }] }],
    [
      'a gap in the numbering',
      {
        data: [
          { index: 0, embedding: [1] },
          { index: 2, embedding: [1] },
        ],
      },
    ],
  ])('refuses %s', async (_name, body) => {
    const embedder = new OpenAiEmbedder({
      baseUrl: 'http://x/v1',
      model: 'm',
      fetch: answer(body),
    });

    await expect(embedder.embed(['a', 'b'])).rejects.toBeInstanceOf(ProviderError);
  });
  it('fails when the provider answers with an error', async () => {
    const embedder = new OpenAiEmbedder({
      baseUrl: 'http://x/v1',
      model: 'm',
      fetch: answer({}, 500),
    });

    await expect(embedder.embed(['a'])).rejects.toBeInstanceOf(ProviderError);
  });
});
