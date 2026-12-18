import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Request } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../clock.js';
import { JwksKeySource } from '../auth/jwks.js';
import { signJwt, signJwtEs256, type PublicKey } from '../auth/jwt.js';
import { bearerAuthenticator } from './bearer-authenticator.js';

const NOW = new Date(1_800_000_000_000);
const nowS = NOW.getTime() / 1000;
const time = { now: NOW };
const clock: Clock = { now: () => time.now };
const claims = {
  sub: 'alice',
  iss: 'payment-ai',
  aud: 'payment-ai',
  iat: nowS - 5,
  exp: nowS + 300,
};
const base = { issuer: 'payment-ai', audience: 'payment-ai', clock };
const asRequest = (token: string): Request =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- only the headers are read
  ({ headers: { authorization: `Bearer ${token}` } }) as Request;

const pair = (): { privateKey: KeyObject; publicKey: KeyObject } =>
  generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwkOf = (kid: string, publicKey: KeyObject): Record<string, unknown> => ({
  kty: 'EC',
  crv: 'P-256',
  kid,
  ...publicKey.export({ format: 'jwk' }),
});
/** A key source that serves what `published` holds right now and counts the requests. */
const source = (
  published: () => Record<string, unknown>[],
): { keys: JwksKeySource; calls: () => number } => {
  let calls = 0;
  const keys = new JwksKeySource({
    clock,
    refreshSeconds: 3600,
    fetchText: () => {
      calls += 1;
      return Promise.resolve(JSON.stringify({ keys: published() }));
    },
  });
  return { keys, calls: () => calls };
};

describe('bearerAuthenticator with keys published by the issuer', () => {
  beforeEach(() => {
    time.now = NOW;
  });

  it('accepts an ES256 token signed with a published key', async () => {
    const k = pair();
    const { keys } = source(() => [jwkOf('k1', k.publicKey)]);
    const authenticate = bearerAuthenticator({ ...base, keySource: keys });

    const token = signJwtEs256(claims, k.privateKey, 'k1');

    expect(await authenticate(asRequest(token))).toEqual({ userId: 'alice', roles: [] });
  });
  it('refuses a token signed with another key under a published kid', async () => {
    const published = pair();
    const { keys } = source(() => [jwkOf('k1', published.publicKey)]);
    const authenticate = bearerAuthenticator({ ...base, keySource: keys });

    const token = signJwtEs256(claims, pair().privateKey, 'k1');

    expect(await authenticate(asRequest(token))).toBeUndefined();
  });
  it('picks up a key added by a rotation', async () => {
    const first = pair();
    const second = pair();
    let published = [jwkOf('k1', first.publicKey)];
    const { keys } = source(() => published);
    const authenticate = bearerAuthenticator({ ...base, keySource: keys });
    await authenticate(asRequest(signJwtEs256(claims, first.privateKey, 'k1')));

    published = [jwkOf('k1', first.publicKey), jwkOf('k2', second.publicKey)];
    // The first refresh was a moment ago: wait out the one-minute minimum between requests.
    const later = new Date(NOW.getTime() + 61_000);
    time.now = later;
    const token = signJwtEs256(
      { ...claims, iat: later.getTime() / 1000 - 5, exp: later.getTime() / 1000 + 300 },
      second.privateKey,
      'k2',
    );

    expect(await authenticate(asRequest(token))).toEqual({ userId: 'alice', roles: [] });
  });
  it('uses the keys of the environment as well, without asking the issuer for them', async () => {
    const k = pair();
    const { keys, calls } = source(() => []);
    const inEnv: PublicKey = { kid: 'env', key: k.publicKey };
    const authenticate = bearerAuthenticator({ ...base, publicKeys: [inEnv], keySource: keys });

    const token = signJwtEs256(claims, k.privateKey, 'env');

    expect(await authenticate(asRequest(token))).toEqual({ userId: 'alice', roles: [] });
    expect(calls()).toBe(1); // the kid was not known to the cache; the answer still came from the environment
  });
  it('never asks the issuer for an HS256 token or something that is not a token', async () => {
    const { keys, calls } = source(() => []);
    const secret = 's'.repeat(40);
    const authenticate = bearerAuthenticator({ ...base, secret, keySource: keys });

    expect(await authenticate(asRequest(signJwt(claims, secret)))).toEqual({
      userId: 'alice',
      roles: [],
    });
    expect(await authenticate(asRequest('garbage'))).toBeUndefined();
    expect(calls()).toBe(0);
  });
  it('refuses an ES256 token when the issuer cannot be reached and the environment has no key', async () => {
    const keys = new JwksKeySource({
      clock,
      refreshSeconds: 3600,
      fetchText: () => Promise.reject(new Error('down')),
    });
    const authenticate = bearerAuthenticator({ ...base, keySource: keys });

    const token = signJwtEs256(claims, pair().privateKey, 'k1');

    expect(await authenticate(asRequest(token))).toBeUndefined();
  });
});
