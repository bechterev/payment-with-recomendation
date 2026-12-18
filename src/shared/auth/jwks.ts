import { createPublicKey } from 'node:crypto';
import type { Clock } from '../clock.js';
import { isKid, type PublicKey } from './jwt.js';

/**
 * ES256 public keys published by the token issuer as a JWKS document (RFC 7517) at a URL (ADR 0026).
 * Only verification keys come this way: the issuer rotates them without a deploy of this service.
 *
 * Fail-closed rules: a document with no usable key is a failure (the keys we had stay); keys that
 * could not be refreshed for a day stop being used; the token never brings its own key or URL.
 */

export class JwksError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'JwksError';
  }
}

const MAX_KEYS = 20;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One JWK as a key, or undefined when it is not an ES256 verification key we can use. */
const toPublicKey = (entry: unknown): PublicKey | undefined => {
  if (!isRecord(entry)) return undefined;
  const { kty, crv, kid, x, y, use, alg, d } = entry;
  if (kty !== 'EC' || crv !== 'P-256' || !isKid(kid)) return undefined;
  if (use !== undefined && use !== 'sig') return undefined;
  if (alg !== undefined && alg !== 'ES256') return undefined;
  // A document that carries a private key is a leak: nothing in it is trusted.
  if (d !== undefined || typeof x !== 'string' || typeof y !== 'string') return undefined;
  try {
    return { kid, key: createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' }) };
  } catch {
    return undefined;
  }
};

/** Keys that can be used, in document order; a repeated kid keeps its first key. */
export const parseJwks = (text: string): readonly PublicKey[] => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new JwksError('the document is not JSON');
  }
  if (!isRecord(document) || !Array.isArray(document['keys'])) {
    throw new JwksError('the document has no keys list');
  }
  const keys: PublicKey[] = [];
  for (const entry of (document['keys'] as unknown[]).slice(0, MAX_KEYS)) {
    const key = toPublicKey(entry);
    if (key !== undefined && !keys.some((k) => k.kid === key.kid)) keys.push(key);
  }
  if (keys.length === 0) throw new JwksError('the document has no usable ES256 key');
  return keys;
};

/** Never asks the issuer more often than this, whatever the tokens say. */
const MIN_RETRY_MS = 60_000;
/** Keys older than this many refresh periods are dropped, so a compromised key cannot live on. */
const STALE_PERIODS = 24;

export interface JwksDeps {
  /** Returns the document text, or throws a JwksError with a reason that is safe to log. */
  readonly fetchText: () => Promise<string>;
  readonly clock: Clock;
  readonly refreshSeconds: number;
  readonly report?: (outcome: 'refreshed' | 'failed', reason?: string) => void;
}

export class JwksKeySource {
  private cache: readonly PublicKey[] = [];
  private fetchedAt: number | undefined;
  private attemptedAt: number | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(private readonly deps: JwksDeps) {}

  /**
   * The keys to verify with. Refreshes when the cache is older than the refresh period, or when `kid`
   * is not in it (a rotation), but not more often than once a minute: a stream of tokens with made-up
   * kids cannot turn into a stream of requests to the issuer. Never throws.
   */
  async keys(kid?: string): Promise<readonly PublicKey[]> {
    const refreshMs = this.deps.refreshSeconds * 1000;
    const now = this.deps.clock.now().getTime();
    const age = this.fetchedAt === undefined ? Infinity : now - this.fetchedAt;
    const unknownKid = kid !== undefined && !this.cache.some((k) => k.kid === kid);
    if (age >= refreshMs || unknownKid) {
      if (this.inFlight !== undefined) await this.inFlight;
      else if (this.attemptedAt === undefined || now - this.attemptedAt >= MIN_RETRY_MS) {
        this.attemptedAt = now;
        this.inFlight = this.refresh().finally(() => {
          this.inFlight = undefined;
        });
        await this.inFlight;
      }
    }
    const usable =
      this.fetchedAt !== undefined &&
      this.deps.clock.now().getTime() - this.fetchedAt < refreshMs * STALE_PERIODS;
    return usable ? this.cache : [];
  }

  private async refresh(): Promise<void> {
    try {
      this.cache = parseJwks(await this.deps.fetchText());
      this.fetchedAt = this.deps.clock.now().getTime();
      this.deps.report?.('refreshed');
    } catch (error) {
      // Only our own reasons are reported: a network error can carry the URL.
      this.deps.report?.('failed', error instanceof JwksError ? error.message : 'unexpected error');
    }
  }
}
