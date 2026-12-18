import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Clock } from '../clock.js';
import { JwksError, JwksKeySource, parseJwks } from './jwks.js';

const jwk = (kid: string, over: Record<string, unknown> = {}): Record<string, unknown> => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', kid, x, y, use: 'sig', alg: 'ES256', ...over };
};
const doc = (...keys: unknown[]): string => JSON.stringify({ keys });

describe('parseJwks', () => {
  it('reads ES256 keys by kid', () => {
    const keys = parseJwks(doc(jwk('k1'), jwk('k2')));

    expect(keys.map((k) => k.kid)).toEqual(['k1', 'k2']);
    expect(keys[0]?.key.asymmetricKeyType).toBe('ec');
  });
  it('accepts a key that does not state its use or algorithm', () => {
    expect(parseJwks(doc(jwk('k1', { use: undefined, alg: undefined })))).toHaveLength(1);
  });
  it('skips what is not a usable ES256 verification key, and keeps the rest', () => {
    const p384Key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey;
    const p384 = { kty: 'EC', crv: 'P-384', kid: 'p384', ...p384Key.export({ format: 'jwk' }) };
    const rsa = { kty: 'RSA', kid: 'rsa', n: 'AQAB', e: 'AQAB' };
    const bad = [
      rsa,
      p384,
      jwk('enc', { use: 'enc' }),
      jwk('rs', { alg: 'RS256' }),
      jwk('private', { d: 'AAAA' }),
      jwk('no x', { x: undefined }),
      jwk('bad-point', { x: 'AAAA', y: 'AAAA' }),
      jwk('', {}),
      jwk('x'.repeat(33)),
      'text',
      null,
      [],
    ];

    expect(parseJwks(doc(...bad, jwk('good'))).map((k) => k.kid)).toEqual(['good']);
  });
  it('keeps the first key of a repeated kid', () => {
    const first = jwk('k1');
    const keys = parseJwks(doc(first, jwk('k1')));

    expect(keys).toHaveLength(1);
    const exported = keys[0]?.key.export({ format: 'jwk' });
    expect(exported?.x).toBe(first['x']);
  });
  it('reads at most 20 keys', () => {
    const many = Array.from({ length: 25 }, (_, i) => jwk(`k${String(i)}`));

    expect(parseJwks(doc(...many))).toHaveLength(20);
  });
  it('fails for a document that is not JSON, has no list, or has no usable key', () => {
    for (const text of ['{nope', '[]', '{}', '{"keys":"x"}', doc(), doc({ kty: 'RSA' })]) {
      expect(() => parseJwks(text)).toThrow(JwksError);
    }
  });
});

describe('JwksKeySource', () => {
  const HOUR = 3_600_000;
  const t = { now: 1_800_000_000_000 };
  const clock: Clock = { now: () => new Date(t.now) };
  const build = (
    responses: (string | Error)[],
  ): { source: JwksKeySource; calls: () => number; reports: string[] } => {
    let n = 0;
    const reports: string[] = [];
    const source = new JwksKeySource({
      clock,
      refreshSeconds: 3600,
      fetchText: () => {
        const next = responses[Math.min(n, responses.length - 1)];
        n += 1;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? '');
      },
      report: (outcome, reason) =>
        reports.push(reason === undefined ? outcome : `${outcome}:${reason}`),
    });
    return { source, calls: () => n, reports };
  };
  const kids = async (source: JwksKeySource, kid?: string): Promise<string[]> =>
    (await source.keys(kid)).map((k) => k.kid);

  it('loads the keys on first use and serves them from the cache after that', async () => {
    const { source, calls, reports } = build([doc(jwk('k1'))]);

    expect(await kids(source, 'k1')).toEqual(['k1']);
    expect(await kids(source, 'k1')).toEqual(['k1']);

    expect(calls()).toBe(1);
    expect(reports).toEqual(['refreshed']);
  });
  it('refreshes when the cache is older than the refresh period', async () => {
    const { source, calls } = build([doc(jwk('k1')), doc(jwk('k2'))]);
    await source.keys('k1');

    t.now += HOUR - 1;
    expect(await kids(source, 'k1')).toEqual(['k1']);
    t.now += 1;

    expect(await kids(source, 'k2')).toEqual(['k2']);
    expect(calls()).toBe(2);
  });
  it('picks up a rotated key when a token names a kid it does not know', async () => {
    const { source, calls } = build([doc(jwk('k1')), doc(jwk('k1'), jwk('k2'))]);
    await source.keys('k1');

    t.now += 60_000;

    expect(await kids(source, 'k2')).toEqual(['k1', 'k2']);
    expect(calls()).toBe(2);
  });
  it('asks the issuer at most once a minute, however many unknown kids arrive', async () => {
    const { source, calls } = build([doc(jwk('k1'))]);
    await source.keys('k1');

    t.now += 59_999;
    await source.keys('unknown-1');
    await source.keys('unknown-2');
    expect(calls()).toBe(1);

    t.now += 1;
    await source.keys('unknown-3');
    expect(calls()).toBe(2);
  });
  it('sends one request for many callers that arrive together', async () => {
    const { source, calls } = build([doc(jwk('k1'))]);

    const all = await Promise.all([source.keys('k1'), source.keys('k1'), source.keys('k1')]);

    expect(all.map((keys) => keys.length)).toEqual([1, 1, 1]);
    expect(calls()).toBe(1);
  });
  it('keeps the keys it has when a refresh fails, and says why without the details', async () => {
    const { source, reports } = build([
      doc(jwk('k1')),
      new Error('connect ECONNREFUSED https://secret.example/keys'),
    ]);
    await source.keys('k1');

    t.now += HOUR;

    expect(await kids(source, 'k1')).toEqual(['k1']);
    expect(reports).toEqual(['refreshed', 'failed:unexpected error']);
  });
  it('keeps the keys it has when the new document is unusable', async () => {
    const { source, reports } = build([doc(jwk('k1')), doc({ kty: 'RSA' })]);
    await source.keys('k1');

    t.now += HOUR;

    expect(await kids(source, 'k1')).toEqual(['k1']);
    expect(reports[1]).toBe('failed:the document has no usable ES256 key');
  });
  it('stops using keys it could not refresh for 24 refresh periods', async () => {
    const { source } = build([doc(jwk('k1')), new JwksError('down')]);
    await source.keys('k1');

    t.now += 24 * HOUR - 1;
    expect(await kids(source, 'k1')).toEqual(['k1']);

    t.now += 1;
    expect(await kids(source, 'k1')).toEqual([]);
  });
  it('has no keys when the first load fails, and tries again after a minute', async () => {
    const { source, calls } = build([new JwksError('down'), doc(jwk('k1'))]);

    expect(await kids(source, 'k1')).toEqual([]);
    t.now += 59_999;
    expect(await kids(source, 'k1')).toEqual([]);
    expect(calls()).toBe(1);

    t.now += 1;
    expect(await kids(source, 'k1')).toEqual(['k1']);
  });
});
