import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signJwt, verifyJwt, type JwtRules } from './jwt.js';

const SECRET = 'unit-test-secret-0123456789-abcdefghij';
const NOW = new Date(1_800_000_000_000);
const nowS = NOW.getTime() / 1000;
const rules: JwtRules = { secret: SECRET, issuer: 'payment-ai', audience: 'payment-ai', now: NOW };
const claims = {
  sub: 'alice',
  iss: 'payment-ai',
  aud: 'payment-ai',
  iat: nowS - 10,
  exp: nowS + 300,
};

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
/** A token built by hand, so tests can forge things signJwt would never produce. */
const forge = (header: unknown, payload: unknown, secret = SECRET): string => {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};
const HEADER = { alg: 'HS256', typ: 'JWT' };

describe('verifyJwt', () => {
  it('accepts a token signed by us and returns the subject', () => {
    expect(verifyJwt(signJwt(claims, SECRET), rules)).toEqual({
      sub: 'alice',
      roles: [],
      iat: nowS - 10,
    });
  });
  it('accepts an audience given as a list that contains ours', () => {
    const token = signJwt({ ...claims, aud: ['other', 'payment-ai'] }, SECRET);

    expect(verifyJwt(token, rules)).toEqual({ sub: 'alice', roles: [], iat: nowS - 10 });
  });

  describe('key rotation', () => {
    const OLD = 'previous-secret-0123456789-abcdefghijk';

    it('accepts a token signed with a previous secret while it is still listed', () => {
      const token = signJwt(claims, OLD);

      expect(verifyJwt(token, rules)).toBeUndefined();
      expect(verifyJwt(token, { ...rules, previousSecrets: [OLD] })).toMatchObject({
        sub: 'alice',
      });
    });
    it('accepts the current secret as before, and refuses a secret that is not listed', () => {
      const rotated = { ...rules, previousSecrets: [OLD] };

      expect(verifyJwt(signJwt(claims, SECRET), rotated)).toMatchObject({ sub: 'alice' });
      expect(
        verifyJwt(signJwt(claims, 'unlisted-secret-0123456789-abcdefghijk'), rotated),
      ).toBeUndefined();
    });
  });

  describe('issue time', () => {
    it('requires iat: revocation depends on it', () => {
      const noIat: Record<string, unknown> = { ...claims };
      delete noIat['iat'];

      expect(verifyJwt(forge(HEADER, noIat), rules)).toBeUndefined();
    });
    it.each(['now', null, Number.NaN, Infinity, {}])(
      'rejects iat %j that is not a number',
      (iat) => {
        expect(verifyJwt(forge(HEADER, { ...claims, iat }), rules)).toBeUndefined();
      },
    );
    it('rejects a token issued in the future, with a small allowance for clock drift', () => {
      expect(verifyJwt(signJwt({ ...claims, iat: nowS + 60 }, SECRET), rules)).toBeDefined();
      expect(verifyJwt(signJwt({ ...claims, iat: nowS + 61 }, SECRET), rules)).toBeUndefined();
    });
  });

  describe('time', () => {
    it('rejects an expired token, also at the exact expiry second', () => {
      expect(verifyJwt(signJwt({ ...claims, exp: nowS - 1 }, SECRET), rules)).toBeUndefined();
      expect(verifyJwt(signJwt({ ...claims, exp: nowS }, SECRET), rules)).toBeUndefined();
      expect(verifyJwt(signJwt({ ...claims, exp: nowS + 1 }, SECRET), rules)).toBeDefined();
    });
    it('rejects a token without an expiry: no eternal tokens', () => {
      const noExp: Record<string, unknown> = { ...claims };
      delete noExp['exp'];

      expect(verifyJwt(forge(HEADER, noExp), rules)).toBeUndefined();
    });
    it.each(['300', null, Number.NaN, Infinity, {}, []])(
      'rejects exp %j that is not a number',
      (exp) => {
        expect(verifyJwt(forge(HEADER, { ...claims, exp }), rules)).toBeUndefined();
      },
    );
    it('rejects a token that is not valid yet (nbf)', () => {
      expect(verifyJwt(forge(HEADER, { ...claims, nbf: nowS + 5 }), rules)).toBeUndefined();
      expect(verifyJwt(forge(HEADER, { ...claims, nbf: nowS }), rules)).toBeDefined();
    });
  });

  describe('signature and header', () => {
    it('rejects a token signed with another secret', () => {
      expect(
        verifyJwt(signJwt(claims, 'another-secret-another-secret-another!!'), rules),
      ).toBeUndefined();
    });
    it('rejects a changed payload under the old signature', () => {
      const [h, , s] = signJwt(claims, SECRET).split('.');
      const tampered = `${h ?? ''}.${b64({ ...claims, sub: 'mallory' })}.${s ?? ''}`;

      expect(verifyJwt(tampered, rules)).toBeUndefined();
    });
    it.each([
      ['alg none', { alg: 'none', typ: 'JWT' }],
      ['lowercase hs256', { alg: 'hs256', typ: 'JWT' }],
      ['HS512', { alg: 'HS512', typ: 'JWT' }],
      ['RS256', { alg: 'RS256', typ: 'JWT' }],
      ['no alg', { typ: 'JWT' }],
      ['an odd typ', { alg: 'HS256', typ: 'evil' }],
    ])('rejects %s even with a correct HS256 signature', (_n, header) => {
      expect(verifyJwt(forge(header, claims), rules)).toBeUndefined();
    });
    it('rejects "alg none" with an empty signature', () => {
      const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;

      expect(verifyJwt(unsigned, rules)).toBeUndefined();
    });
  });

  describe('claims', () => {
    it.each([
      ['another issuer', { iss: 'someone-else' }],
      ['no issuer', { iss: undefined }],
      ['another audience', { aud: 'someone-else' }],
      ['no audience', { aud: undefined }],
      ['an audience list without ours', { aud: ['a', 'b'] }],
      ['no subject', { sub: undefined }],
      ['an empty subject', { sub: '' }],
      ['a numeric subject', { sub: 42 }],
      ['a subject with spaces', { sub: 'a b' }],
      ['a subject that is too long', { sub: 'a'.repeat(65) }],
      ['an internal actor as subject', { sub: 'system:psp' }],
    ])('rejects %s', (_name, patch) => {
      expect(verifyJwt(forge(HEADER, { ...claims, ...patch }), rules)).toBeUndefined();
    });
  });

  describe('malformed input', () => {
    it.each([
      '',
      'abc',
      'a.b',
      'a.b.c.d',
      '..',
      'not base64!.x.y',
      `${b64(HEADER)}.${b64('a string')}.x`,
      `${b64([])}.${b64(claims)}.x`,
      'x'.repeat(5000),
    ])('returns undefined for %j and never throws', (token) => {
      expect(verifyJwt(token, rules)).toBeUndefined();
    });
    it('rejects a payload that is not JSON', () => {
      const body = `${b64(HEADER)}.${Buffer.from('{oops').toString('base64url')}`;
      const token = `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;

      expect(verifyJwt(token, rules)).toBeUndefined();
    });
  });
});

describe('roles', () => {
  it('returns no roles for an ordinary token', () => {
    expect(verifyJwt(signJwt(claims, SECRET), rules)).toEqual({
      sub: 'alice',
      roles: [],
      iat: nowS - 10,
    });
  });
  it('returns the operator role when the token carries it', () => {
    const token = signJwt({ ...claims, roles: ['operator'] }, SECRET);

    expect(verifyJwt(token, rules)).toEqual({ sub: 'alice', roles: ['operator'], iat: nowS - 10 });
  });
  it.each([
    ['an unknown role', ['admin']],
    ['a known role next to an unknown one', ['operator', 'root']],
    ['a string instead of a list', 'operator'],
    ['a number in the list', [1]],
    ['an object', { operator: true }],
    ['null', null],
  ])(
    'rejects the whole token for %s (a role we do not know is a mistake, not a hint)',
    (_n, roles) => {
      expect(verifyJwt(forge(HEADER, { ...claims, roles }), rules)).toBeUndefined();
    },
  );
  it('refuses to sign an unknown role', () => {
    expect(() => signJwt({ ...claims, roles: ['root' as never] }, SECRET)).toThrow();
  });
});

describe('signJwt', () => {
  it('refuses to sign a token the verifier would not accept (no subject, or an internal actor)', () => {
    expect(() => signJwt({ ...claims, sub: 'system:psp' }, SECRET)).toThrow();
    expect(() => signJwt({ ...claims, sub: '' }, SECRET)).toThrow();
  });
  it('refuses a secret that is too short', () => {
    expect(() => signJwt(claims, 'short')).toThrow();
  });
});
