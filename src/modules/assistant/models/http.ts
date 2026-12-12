/** The part of `fetch` the adapters use, so tests can supply a fake without a network. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** A provider answered badly or not at all. The message never contains keys, URLs or response bodies. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** A model answer is a few KB; anything near this size is a misbehaving or hostile endpoint. */
export const MAX_RESPONSE_BYTES = 1_000_000;

const readLimited = async (response: Response, maxBytes: number): Promise<string> => {
  const body = response.body;
  if (body === null) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  for (;;) {
    const chunk = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (chunk.done) break;
    const value = chunk.value ?? new Uint8Array();
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError('provider response is too large');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
};

export interface PostOptions {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly signal: AbortSignal;
}

/** POSTs JSON and returns the parsed JSON answer, or throws ProviderError. */
export const postJson = async (
  fetchImpl: FetchLike,
  url: string,
  options: PostOptions,
): Promise<unknown> => {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...options.headers },
    body: JSON.stringify(options.body),
    signal: options.signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ProviderError(`provider answered HTTP ${String(response.status)}`, response.status);
  }
  const text = await readLimited(response, MAX_RESPONSE_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError('provider returned something that is not JSON');
  }
};

/** Rough token count, used only when a provider does not report usage. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3);
