import { JwksError } from './jwks.js';

const MAX_BYTES = 65_536;

/**
 * Where the issuer publishes its keys: https, or plain http only for a machine's own loopback address
 * (local development). Anything else is refused when the configuration is read.
 */
export const parseJwksUrl = (value: string): URL | undefined => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.protocol === 'https:') return url;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'http:' && loopback ? url : undefined;
};

/**
 * Reads the document: one GET, no redirects (a redirect could lead anywhere), a time limit and a size
 * limit. Errors carry only a fixed reason, never the URL.
 */
export const httpJwksFetcher =
  (url: URL, options: { readonly timeoutMs?: number } = {}): (() => Promise<string>) =>
  async () => {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
      });
    } catch {
      throw new JwksError('the request failed or timed out');
    }
    if (response.status !== 200)
      throw new JwksError(`the issuer answered ${String(response.status)}`);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new JwksError('the answer has no body');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = (await reader.read()) as {
          done: boolean;
          value: Uint8Array | undefined;
        };
        if (done || value === undefined) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel();
          throw new JwksError('the answer is too large');
        }
        chunks.push(value);
      }
    } catch (error) {
      throw error instanceof JwksError ? error : new JwksError('the answer could not be read');
    }
    return Buffer.concat(chunks).toString('utf8');
  };
