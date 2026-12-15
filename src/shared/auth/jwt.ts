import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal HS256 JSON Web Token: sign and verify, nothing else.
 * Only what this service needs is accepted, and everything else is refused:
 * a fixed algorithm (no `alg` negotiation, so no "none" and no key confusion), a mandatory expiry,
 * a mandatory issuer and audience, and a subject that is a plain user id.
 * For a production identity provider, prefer a maintained library (for example `jose`) and keys
 * that can be rotated; see ADR 0011.
 */

export const MIN_SECRET_LENGTH = 32;
const MAX_TOKEN_LENGTH = 4096;
const USER_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface JwtRules {
  readonly secret: string;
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

const hasAudience = (aud: unknown, expected: string): boolean =>
  aud === expected || (Array.isArray(aud) && aud.includes(expected));

/** Returns the authenticated user id, or undefined for ANY problem. Never throws. */
export interface Verified {
  readonly sub: string;
  readonly roles: readonly Role[];
}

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
  if (head?.['alg'] !== 'HS256') return undefined;
  if (head['typ'] !== undefined && head['typ'] !== 'JWT') return undefined;

  const given = Buffer.from(signature, 'base64url');
  const expected = mac(`${header}.${payload}`, rules.secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;

  const claims = parseObject(payload);
  if (claims === undefined) return undefined;
  const nowSeconds = rules.now.getTime() / 1000;
  const { exp, nbf, iss, aud, sub, roles } = claims;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= nowSeconds) return undefined;
  if (nbf !== undefined && (typeof nbf !== 'number' || !(nbf <= nowSeconds))) return undefined;
  if (iss !== rules.issuer || !hasAudience(aud, rules.audience)) return undefined;
  if (!isUserId(sub)) return undefined;
  if (roles !== undefined && !(Array.isArray(roles) && roles.every(isRole))) return undefined;
  return { sub, roles: roles ?? [] };
};
