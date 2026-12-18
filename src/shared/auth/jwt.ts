import { createHmac, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

/**
 * Minimal JSON Web Token: sign and verify, nothing else. Two algorithms, each tied to its own kind of
 * key, so the header never chooses how a key is used (no "none", no key confusion):
 *  - HS256 with shared secrets (ADR 0011, 0020);
 *  - ES256 (ECDSA P-256) with public keys found by `kid`: the service can only verify (ADR 0022).
 * A mandatory expiry and issue time, a mandatory issuer and audience, and a subject that is a plain
 * user id are required of both.
 */

export const MIN_SECRET_LENGTH = 32;
const MAX_TOKEN_LENGTH = 4096;
const USER_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** How far ahead of our clock a token's `iat` may be (clock drift between issuer and verifier). */
const IAT_SKEW_SECONDS = 60;

export interface PublicKey {
  readonly kid: string;
  /** An EC key on the P-256 curve (checked when the configuration is read). */
  readonly key: KeyObject;
}

const KID = /^[A-Za-z0-9._-]{1,32}$/;
export const isKid = (value: unknown): value is string =>
  typeof value === 'string' && KID.test(value);

export interface JwtRules {
  /** Shared secret for HS256 (ADR 0011). Without it no HS256 token is accepted. */
  readonly secret?: string;
  /** Keys that were current before a rotation: tokens signed with them are still accepted. */
  readonly previousSecrets?: readonly string[];
  /** ES256 public keys by `kid`. The matching private keys never reach this service. */
  readonly publicKeys?: readonly PublicKey[];
  readonly issuer: string;
  readonly audience: string;
  readonly now: Date;
}

/** The only roles that exist. An unknown role in a token is treated as an error. */
export const ROLES = ['operator'] as const;
export type Role = (typeof ROLES)[number];
const isRole = (value: unknown): value is Role => ROLES.some((r) => r === value);

export interface JwtClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  /** Seconds since the epoch. */
  readonly iat: number;
  readonly exp: number;
  readonly roles?: readonly Role[];
}

/** `system:*` ids belong to internal actors (the payment provider); a caller must never be one. */
export const isUserId = (value: unknown): value is string =>
  typeof value === 'string' && USER_ID.test(value) && !value.startsWith('system:');

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const mac = (data: string, secret: string): Buffer =>
  createHmac('sha256', secret).update(data).digest();

const parseObject = (segment: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

export const signJwt = (claims: JwtClaims, secret: string): string => {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error('JWT secret is too short');
  if (!isUserId(claims.sub)) throw new Error('JWT subject is not a valid user id');
  if (!(claims.roles ?? []).every(isRole)) throw new Error('JWT carries an unknown role');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${body}.${mac(body, secret).toString('base64url')}`;
};

/**
 * Signs with an ECDSA P-256 private key (ES256). The service itself never holds a private key; this
 * is for the development token script and for tests.
 */
export const signJwtEs256 = (claims: JwtClaims, privateKey: KeyObject, kid: string): string => {
  if (!isKid(kid)) throw new Error('JWT kid is not valid');
  if (!isUserId(claims.sub)) throw new Error('JWT subject is not a valid user id');
  if (!(claims.roles ?? []).every(isRole)) throw new Error('JWT carries an unknown role');
  const body = `${encode({ alg: 'ES256', typ: 'JWT', kid })}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(body), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${body}.${signature.toString('base64url')}`;
};

const hasAudience = (aud: unknown, expected: string): boolean =>
  aud === expected || (Array.isArray(aud) && aud.includes(expected));

const verifiedByHmac = (signed: string, given: Buffer, rules: JwtRules): boolean => {
  // Every accepted key is tried (no early exit), so the time taken does not say which one matched.
  const secrets = [
    ...(rules.secret === undefined ? [] : [rules.secret]),
    ...(rules.previousSecrets ?? []),
  ];
  const matches = secrets.map((secret) => {
    const expected = mac(signed, secret);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  return matches.includes(true);
};

/** The key comes from the configured list by `kid`; the token never brings its own key. */
const verifiedByPublicKey = (
  signed: string,
  given: Buffer,
  kid: unknown,
  rules: JwtRules,
): boolean => {
  if (!isKid(kid)) return false;
  const found = rules.publicKeys?.find((k) => k.kid === kid);
  if (found === undefined) return false;
  try {
    return verify(
      'sha256',
      Buffer.from(signed),
      { key: found.key, dsaEncoding: 'ieee-p1363' },
      given,
    );
  } catch {
    return false;
  }
};

/** Returns the authenticated user id, or undefined for ANY problem. Never throws. */
export interface Verified {
  readonly sub: string;
  readonly roles: readonly Role[];
  /** When the token was issued, in seconds. A revocation of the user's tokens is compared to this. */
  readonly iat: number;
}

/**
 * The `kid` an ES256 token names, read before the signature is checked. Only used to decide which keys
 * to load: the token is still verified against keys from our own configuration or the issuer's JWKS.
 */
export const unverifiedKid = (token: string): string | undefined => {
  const header = token.split('.')[0];
  if (header === undefined || !SEGMENT.test(header)) return undefined;
  const head = parseObject(header);
  return head?.['alg'] === 'ES256' && isKid(head['kid']) ? head['kid'] : undefined;
};

export const verifyJwt = (token: string, rules: JwtRules): Verified | undefined => {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return undefined;
  const parts = token.split('.');
  const [header, payload, signature] = parts;
  if (
    parts.length !== 3 ||
    header === undefined ||
    payload === undefined ||
    signature === undefined
  )
    return undefined;
  if (![header, payload, signature].every((p) => SEGMENT.test(p))) return undefined;

  const head = parseObject(header);
  if (head === undefined) return undefined;
  if (head['typ'] !== undefined && head['typ'] !== 'JWT') return undefined;

  const given = Buffer.from(signature, 'base64url');
  const signed = `${header}.${payload}`;
  const genuine =
    head['alg'] === 'HS256'
      ? verifiedByHmac(signed, given, rules)
      : head['alg'] === 'ES256'
        ? verifiedByPublicKey(signed, given, head['kid'], rules)
        : false;
  if (!genuine) return undefined;

  const claims = parseObject(payload);
  if (claims === undefined) return undefined;
  const nowSeconds = rules.now.getTime() / 1000;
  const { exp, iat, nbf, iss, aud, sub, roles } = claims;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= nowSeconds) return undefined;
  if (typeof iat !== 'number' || !Number.isFinite(iat) || iat > nowSeconds + IAT_SKEW_SECONDS) {
    return undefined;
  }
  if (nbf !== undefined && (typeof nbf !== 'number' || !(nbf <= nowSeconds))) return undefined;
  if (iss !== rules.issuer || !hasAudience(aud, rules.audience)) return undefined;
  if (!isUserId(sub)) return undefined;
  if (roles !== undefined && !(Array.isArray(roles) && roles.every(isRole))) return undefined;
  return { sub, roles: roles ?? [], iat };
};
