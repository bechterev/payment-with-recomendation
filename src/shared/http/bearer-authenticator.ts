import type { Request } from 'express';
import { verifyJwt } from '../auth/jwt.js';
import type { Clock } from '../clock.js';
import type { Authenticator } from './auth.guard.js';

export interface BearerRules {
  readonly secret: string;
  readonly issuer: string;
  readonly audience: string;
  readonly clock: Clock;
}

// "Bearer <token>": exactly one space, scheme case-insensitive (RFC 7235), nothing after the token.
const BEARER = /^Bearer ([A-Za-z0-9_.-]+)$/i;

export const bearerAuthenticator =
  (rules: BearerRules): Authenticator =>
  (request: Request) => {
    const header = request.headers.authorization;
    if (typeof header !== 'string') return undefined;
    const token = BEARER.exec(header)?.[1];
    if (token === undefined) return undefined;
    const verified = verifyJwt(token, { ...rules, now: rules.clock.now() });
    return verified === undefined ? undefined : { userId: verified.sub, roles: verified.roles };
  };
