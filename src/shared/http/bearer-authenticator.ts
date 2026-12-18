import type { Request } from 'express';
import type { JwksKeySource } from '../auth/jwks.js';
import { unverifiedKid, verifyJwt, type PublicKey } from '../auth/jwt.js';
import { isRevoked, type RevocationStore } from '../auth/revocation.js';
import type { Clock } from '../clock.js';
import type { Authenticator } from './auth.guard.js';

export interface BearerRules {
  /** HS256 shared secret. Missing when only ES256 tokens are accepted. */
  readonly secret?: string;
  /** ES256 public keys by kid (ADR 0022). */
  readonly publicKeys?: readonly PublicKey[];
  /** Secrets from before a key rotation: still accepted for verifying, never used for signing. */
  readonly previousSecrets?: readonly string[];
  /** ES256 keys the issuer publishes as a JWKS (ADR 0026), in addition to `publicKeys`. */
  readonly keySource?: Pick<JwksKeySource, 'keys'>;
  readonly issuer: string;
  readonly audience: string;
  readonly clock: Clock;
  /** Without a store no token can be revoked before it expires (tests only; the app always has one). */
  readonly revocations?: RevocationStore;
}

// "Bearer <token>": exactly one space, scheme case-insensitive (RFC 7235), nothing after the token.
const BEARER = /^Bearer ([A-Za-z0-9_.-]+)$/i;

export const bearerAuthenticator =
  (rules: BearerRules): Authenticator =>
  async (request: Request) => {
    const header = request.headers.authorization;
    if (typeof header !== 'string') return undefined;
    const token = BEARER.exec(header)?.[1];
    if (token === undefined) return undefined;
    const { clock, revocations, keySource, ...verifyRules } = rules;
    // Only an ES256 token names a key to look up; HS256 tokens never cause a request to the issuer.
    const kid = unverifiedKid(token);
    const published = keySource === undefined || kid === undefined ? [] : await keySource.keys(kid);
    const verified = verifyJwt(token, {
      ...verifyRules,
      publicKeys: [...(rules.publicKeys ?? []), ...published],
      now: clock.now(),
    });
    if (verified === undefined) return undefined;
    // Only a token that is valid in every other way costs a lookup.
    if (revocations !== undefined) {
      if (isRevoked(verified.iat, await revocations.revokedUntil(verified.sub))) return undefined;
    }
    return { userId: verified.sub, roles: verified.roles };
  };
