import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { JwksError } from './jwks.js';
import { httpJwksFetcher, parseJwksUrl } from './jwks-fetch.js';

describe('parseJwksUrl', () => {
  it('accepts https, and http only for the machine itself', () => {
    for (const ok of [
      'https://issuer.example/.well-known/jwks.json',
      'http://localhost:4000/jwks.json',
      'http://127.0.0.1:4000/jwks.json',
      'http://[::1]:4000/jwks.json',
    ]) {
      expect(parseJwksUrl(ok)?.href).toBe(new URL(ok).href);
    }
  });
  it('refuses other http hosts, other schemes, credentials and nonsense', () => {
    for (const bad of [
      'http://issuer.example/jwks.json',
      'http://localhost.evil.example/jwks.json',
      'ftp://issuer.example/jwks.json',
      'file:///etc/passwd',
      'https://user:pass@issuer.example/jwks.json',
      'issuer.example/jwks.json',
      '',
    ]) {
      expect(parseJwksUrl(bad)).toBeUndefined();
    }
  });
});

describe('httpJwksFetcher', () => {
  let server: Server | undefined;
  const serve = async (handler: Parameters<typeof createServer>[1] & object): Promise<URL> => {
    server = createServer(handler);
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return new URL(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/jwks.json`);
  };
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  });

  it('returns the body of a 200 answer', async () => {
    const url = await serve((_req, res) => res.end('{"keys":[]}'));

    expect(await httpJwksFetcher(url)()).toBe('{"keys":[]}');
  });
  it('fails for any other status, naming only the status', async () => {
    const url = await serve((_req, res) => {
      res.statusCode = 503;
      res.end('down');
    });

    await expect(httpJwksFetcher(url)()).rejects.toThrow('the issuer answered 503');
  });
  it('does not follow a redirect', async () => {
    const url = await serve((_req, res) => {
      res.statusCode = 302;
      res.setHeader('location', 'http://169.254.169.254/');
      res.end();
    });

    await expect(httpJwksFetcher(url)()).rejects.toThrow('the issuer answered 302');
  });
  it('refuses an answer over 64 KiB', async () => {
    const url = await serve((_req, res) => res.end('x'.repeat(65_537)));

    await expect(httpJwksFetcher(url)()).rejects.toThrow('the answer is too large');
  });
  it('accepts an answer of exactly 64 KiB', async () => {
    const url = await serve((_req, res) => res.end('x'.repeat(65_536)));

    expect(await httpJwksFetcher(url)()).toHaveLength(65_536);
  });
  it('gives up after the time limit', async () => {
    const url = await serve(() => undefined);

    await expect(httpJwksFetcher(url, { timeoutMs: 50 })()).rejects.toBeInstanceOf(JwksError);
  });
  it('fails without the address in the message when nobody listens', async () => {
    const url = await serve((_req, res) => res.end('x'));
    await new Promise((resolve) => server?.close(resolve));

    const error = await httpJwksFetcher(url)().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(JwksError);
    expect((error as Error).message).toBe('the request failed or timed out');
  });
});
