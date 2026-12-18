import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signJwtEs256, verifyJwt } from './jwt.js';
import { generateKeyPair, parsePrivateKey, parsePublicKey, parsePublicKeys } from './keys.js';

const pair = generateKeyPair();
const other = generateKeyPair();
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
const der = (key: { export: (o: { type: 'spki'; format: 'der' }) => Buffer }): string =>
  key.export({ type: 'spki', format: 'der' }).toString('base64');

describe('generated key pair', () => {
  it('signs and verifies through the same code the service and the token script use', () => {
    const now = 1_800_000_000;
    const token = signJwtEs256(
      { sub: 'alice', iss: 'i', aud: 'a', iat: now, exp: now + 60 },
      parsePrivateKey(pair.privateKey),
      'dev-1',
    );

    expect(
      verifyJwt(token, {
        issuer: 'i',
        audience: 'a',
        now: new Date(now * 1000),
        publicKeys: [{ kid: 'dev-1', key: parsePublicKey(pair.publicKey) }],
      }),
    ).toMatchObject({ sub: 'alice' });
  });
  it('gives a different pair each time', () => {
    expect(other.publicKey).not.toBe(pair.publicKey);
  });
});

describe('parsing keys', () => {
  it('refuses a key that is not ECDSA P-256, or not a key at all', () => {
    expect(() => parsePublicKey(der(rsa.publicKey))).toThrow();
    expect(() => parsePublicKey(der(p384.publicKey))).toThrow();
    expect(() => parsePublicKey('not a key')).toThrow();
    expect(() => parsePrivateKey(pair.publicKey)).toThrow();
    expect(() =>
      parsePrivateKey(p384.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')),
    ).toThrow();
  });
});

describe('parsePublicKeys', () => {
  it('reads kid:key pairs', () => {
    const problems: string[] = [];

    const keys = parsePublicKeys(`k1:${pair.publicKey}, k2:${other.publicKey}`, problems);

    expect(problems).toEqual([]);
    expect(keys.map((k) => k.kid)).toEqual(['k1', 'k2']);
  });
  it.each([
    ['a missing kid', pair.publicKey],
    ['an empty kid', `:${pair.publicKey}`],
    ['a kid with a space', `a b:${pair.publicKey}`],
    ['a kid that is too long', `${'k'.repeat(33)}:${pair.publicKey}`],
  ])('reports %s', (_name, value) => {
    const problems: string[] = [];

    parsePublicKeys(value, problems);

    expect(problems.join()).toMatch(/AUTH_JWT_PUBLIC_KEYS: each entry must be/);
  });
  it('reports a duplicate kid, a bad key and too many keys, without echoing the key', () => {
    const problems: string[] = [];

    parsePublicKeys(`k1:${pair.publicKey},k1:${other.publicKey}`, problems);
    parsePublicKeys('k1:AAAA', problems);
    parsePublicKeys(
      Array.from({ length: 6 }, (_, i) => `k${String(i)}:${pair.publicKey}`).join(','),
      problems,
    );

    expect(problems.join('\n')).toMatch(/listed twice/);
    expect(problems.join('\n')).toMatch(/the key "k1" is not a base64 ECDSA P-256/);
    expect(problems.join('\n')).toMatch(/at most 5 keys/);
    expect(problems.join('\n')).not.toContain(pair.publicKey);
  });
});
