import { describe, expect, it } from 'vitest';
import type { ChatMessage, LanguageModel, ModelRequest } from '../model.js';
import { createAnthropicModel } from './anthropic.js';
import { createHttpServiceModel } from './http-service.js';
import { MAX_RESPONSE_BYTES, ProviderError, type FetchLike } from './http.js';
import { createOpenAiCompatibleModel } from './openai-compatible.js';

const API_KEY = 'sk-test-very-secret-key-123';

interface Scenario {
  readonly text?: string;
  readonly toolCalls?: readonly { id: string; name: string; args: unknown }[];
  readonly usage?: { input: number; output: number };
}

/** Everything the contract needs to know about one provider's wire format. */
interface Simulator {
  readonly name: string;
  /** False for adapters that cannot estimate: the provider's contract makes usage mandatory. */
  readonly usageOptional: boolean;
  build(fetchImpl: FetchLike): LanguageModel;
  success(scenario: Scenario): Response;
  /** HTTP 200, valid JSON, but not what this provider would ever send. */
  wrongShape(): Response;
  maxTokensIn(body: Record<string, unknown>): unknown;
  toolNamesIn(body: Record<string, unknown>): string[];
  toolResultIdsIn(body: Record<string, unknown>): string[];
  withoutUsage(scenario: Scenario): Response;
}

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const simulators: Simulator[] = [
  {
    name: 'openai-compatible',
    usageOptional: true,
    build: (fetchImpl) =>
      createOpenAiCompatibleModel({
        baseUrl: 'http://models.test/v1',
        model: 'm',
        apiKey: API_KEY,
        fetch: fetchImpl,
      }),
    success: (s) =>
      json({
        choices: [
          {
            message: {
              content: s.text ?? null,
              tool_calls: (s.toolCalls ?? []).map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args) },
              })),
            },
          },
        ],
        usage: { prompt_tokens: s.usage?.input ?? 11, completion_tokens: s.usage?.output ?? 7 },
      }),
    withoutUsage: (s) =>
      json({ choices: [{ message: { content: s.text ?? '', tool_calls: [] } }] }),
    wrongShape: () => json({ not: 'a completion' }),
    maxTokensIn: (b) => b['max_tokens'],
    toolNamesIn: (b) =>
      ((b['tools'] ?? []) as { function: { name: string } }[]).map((t) => t.function.name),
    toolResultIdsIn: (b) =>
      (b['messages'] as { role: string; tool_call_id?: string }[])
        .filter((m) => m.role === 'tool')
        .map((m) => m.tool_call_id ?? ''),
  },
  {
    name: 'anthropic',
    usageOptional: false,
    build: (fetchImpl) =>
      createAnthropicModel({
        baseUrl: 'https://anthropic.test',
        model: 'm',
        apiKey: API_KEY,
        fetch: fetchImpl,
      }),
    success: (s) =>
      json({
        content: [
          ...(s.text === undefined ? [] : [{ type: 'text', text: s.text }]),
          ...(s.toolCalls ?? []).map((c) => ({
            type: 'tool_use',
            id: c.id,
            name: c.name,
            input: c.args,
          })),
        ],
        stop_reason: s.toolCalls?.length ? 'tool_use' : 'end_turn',
        usage: { input_tokens: s.usage?.input ?? 11, output_tokens: s.usage?.output ?? 7 },
      }),
    withoutUsage: (s) => json({ content: [{ type: 'text', text: s.text ?? '' }] }),
    wrongShape: () => json({ not: 'a message' }),
    maxTokensIn: (b) => b['max_tokens'],
    toolNamesIn: (b) => ((b['tools'] ?? []) as { name: string }[]).map((t) => t.name),
    toolResultIdsIn: (b) =>
      (b['messages'] as { content: unknown }[]).flatMap((m) =>
        Array.isArray(m.content)
          ? (m.content as { type: string; tool_use_id?: string }[])
              .filter((x) => x.type === 'tool_result')
              .map((x) => x.tool_use_id ?? '')
          : [],
      ),
  },
  {
    name: 'http-service',
    usageOptional: false,
    build: (fetchImpl) =>
      createHttpServiceModel({
        url: 'http://model-service.test/complete',
        apiKey: API_KEY,
        fetch: fetchImpl,
      }),
    success: (s) =>
      json({
        content: s.text ?? '',
        toolCalls: (s.toolCalls ?? []).map((c) => ({ id: c.id, name: c.name, arguments: c.args })),
        usage: { inputTokens: s.usage?.input ?? 11, outputTokens: s.usage?.output ?? 7 },
      }),
    withoutUsage: (s) => json({ content: s.text ?? '', toolCalls: [] }),
    wrongShape: () => json({ not: 'a completion' }),
    maxTokensIn: (b) => b['maxOutputTokens'],
    toolNamesIn: (b) => (b['tools'] as { name: string }[]).map((t) => t.name),
    toolResultIdsIn: (b) =>
      (b['messages'] as { role: string; toolCallId?: string }[])
        .filter((m) => m.role === 'tool')
        .map((m) => m.toolCallId ?? ''),
  },
];

interface Captured {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}
const capture = (
  respond: () => Response | Promise<Response>,
): { fetchImpl: FetchLike; calls: Captured[] } => {
  const calls: Captured[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body as string) as Record<string, unknown> });
    return respond();
  };
  return { fetchImpl, calls };
};
const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  system: 'be brief',
  messages: [{ role: 'user', content: 'hello' }],
  tools: [
    {
      name: 'list_accounts',
      description: 'accounts',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
  maxOutputTokens: 321,
  signal: new AbortController().signal,
  ...over,
});

describe.each(simulators)('model adapter contract: $name', (sim) => {
  it('returns the answer text and the provider’s token usage', async () => {
    const { fetchImpl } = capture(() =>
      sim.success({ text: 'Hello!', usage: { input: 21, output: 9 } }),
    );

    const response = await sim.build(fetchImpl).complete(request());

    expect(response).toEqual({
      content: 'Hello!',
      toolCalls: [],
      usage: { inputTokens: 21, outputTokens: 9 },
    });
  });
  it('returns tool calls with parsed arguments, next to any text', async () => {
    const { fetchImpl } = capture(() =>
      sim.success({
        text: 'Let me look.',
        toolCalls: [
          { id: 'c1', name: 'get_account', args: { accountId: 'wa' } },
          { id: 'c2', name: 'list_accounts', args: {} },
        ],
      }),
    );

    const response = await sim.build(fetchImpl).complete(request());

    expect(response.content).toBe('Let me look.');
    expect(response.toolCalls).toEqual([
      { id: 'c1', name: 'get_account', arguments: { accountId: 'wa' } },
      { id: 'c2', name: 'list_accounts', arguments: {} },
    ]);
  });
  it('sends the output cap and the tool list', async () => {
    const { fetchImpl, calls } = capture(() => sim.success({ text: 'ok' }));

    await sim.build(fetchImpl).complete(request());

    const body = (calls[0] as Captured).body;
    expect(sim.maxTokensIn(body)).toBe(321);
    expect(sim.toolNamesIn(body)).toEqual(['list_accounts']);
  });
  it('sends no tools when there are none', async () => {
    const { fetchImpl, calls } = capture(() => sim.success({ text: 'ok' }));

    await sim.build(fetchImpl).complete(request({ tools: [] }));

    expect(sim.toolNamesIn((calls[0] as Captured).body)).toEqual([]);
  });
  it('sends a tool result back tied to the call it answers', async () => {
    const { fetchImpl, calls } = capture(() => sim.success({ text: 'done' }));
    const messages: ChatMessage[] = [
      { role: 'user', content: 'balance?' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'list_accounts', arguments: {} }],
      },
      {
        role: 'tool',
        toolCallId: 'c1',
        name: 'list_accounts',
        content: '{"result":{"accounts":[]}}',
      },
    ];

    await sim.build(fetchImpl).complete(request({ messages }));

    expect(sim.toolResultIdsIn((calls[0] as Captured).body)).toEqual(['c1']);
  });
  it('passes the abort signal through, and gives up when it fires', async () => {
    const controller = new AbortController();
    const { fetchImpl, calls } = capture(() => new Promise<Response>(() => undefined));
    const slow: FetchLike = (url, init) =>
      new Promise<Response>((_resolve, reject) => {
        void fetchImpl(url, init);
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });

    const pending = sim.build(slow).complete(request({ signal: controller.signal }));
    controller.abort();

    await expect(pending).rejects.toThrow();
    expect((calls[0] as Captured).init.signal).toBe(controller.signal);
  });
  it.each([400, 401, 429, 500, 503])(
    'rejects HTTP %i without leaking the key or the body',
    async (status) => {
      const { fetchImpl } = capture(() =>
        json({ error: `boom ${API_KEY} internal detail` }, status),
      );

      const error = await sim
        .build(fetchImpl)
        .complete(request())
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).status).toBe(status);
      expect((error as Error).message).not.toContain(API_KEY);
      expect((error as Error).message).not.toContain('internal detail');
    },
  );
  it('rejects a 200 that is not JSON', async () => {
    const { fetchImpl } = capture(() => new Response('<html>gateway</html>', { status: 200 }));

    await expect(sim.build(fetchImpl).complete(request())).rejects.toThrow();
  });
  it('rejects a 200 with the wrong shape', async () => {
    const { fetchImpl } = capture(() => sim.wrongShape());

    await expect(sim.build(fetchImpl).complete(request())).rejects.toThrow();
  });
  it('refuses an oversized response instead of buffering it', async () => {
    const huge = 'x'.repeat(MAX_RESPONSE_BYTES + 10);
    const { fetchImpl } = capture(() => sim.success({ text: huge }));

    await expect(sim.build(fetchImpl).complete(request())).rejects.toThrow(/too large/);
  });
  it.runIf(simulators.length > 0)(
    'handles a missing usage block as the provider contract says',
    async () => {
      const { fetchImpl } = capture(() => sim.withoutUsage({ text: 'hi' }));

      const result = sim.build(fetchImpl).complete(request());

      if (sim.usageOptional) {
        const response = await result;
        // Estimated, never zero: budgets and per-user limits must keep working.
        expect(response.usage.inputTokens).toBeGreaterThan(0);
        expect(response.usage.outputTokens).toBeGreaterThan(0);
      } else {
        await expect(result).rejects.toThrow();
      }
    },
  );
});
