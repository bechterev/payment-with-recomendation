/**
 * Revoking a user's tokens: every token of that user issued up to the revocation moment stops
 * working at once; tokens issued afterwards (a new login) work. One number per user, so the store
 * stays small and a token needs no id of its own. See ADR 0020.
 */
export interface RevocationStore {
  /** Seconds since the epoch: tokens of this user with `iat` at or before it are revoked. */
  revokedUntil(userId: string): Promise<number | undefined>;
  /** Revokes every token of the user issued up to `atSeconds`. A later revocation wins; never moves back. */
  revoke(userId: string, atSeconds: number): Promise<void>;
}

export const REVOCATION_STORE = Symbol('REVOCATION_STORE');

/** True when the token was issued at or before the user's latest revocation. */
export const isRevoked = (iat: number, revokedUntil: number | undefined): boolean =>
  revokedUntil !== undefined && iat <= revokedUntil;

export class InMemoryRevocationStore implements RevocationStore {
  private readonly until = new Map<string, number>();

  revokedUntil(userId: string): Promise<number | undefined> {
    return Promise.resolve(this.until.get(userId));
  }

  revoke(userId: string, atSeconds: number): Promise<void> {
    this.until.set(userId, Math.max(atSeconds, this.until.get(userId) ?? atSeconds));
    return Promise.resolve();
  }
}
