import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { isKid, type PublicKey } from './jwt.js';

/**
 * Keys travel as base64 of their DER form (SPKI for public, PKCS8 for private): one line, no PEM
 * line breaks to lose in an environment variable. Only ECDSA on the P-256 curve (ES256) is accepted.
 */
const isP256 = (key: KeyObject): boolean =>
  key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';

export const parsePublicKey = (base64: string): KeyObject => {
  const key = createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
  if (!isP256(key)) throw new Error('not an ECDSA P-256 public key');
  return key;
};

export const parsePrivateKey = (base64: string): KeyObject => {
  const key = createPrivateKey({
    key: Buffer.from(base64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  if (!isP256(key)) throw new Error('not an ECDSA P-256 private key');
  return key;
};

/** A fresh ES256 key pair, as the strings to put into the environment. */
export const generateKeyPair = (): { privateKey: string; publicKey: string } => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};

export const MAX_PUBLIC_KEYS = 5;

/**
 * `AUTH_JWT_PUBLIC_KEYS`: `kid:base64,kid:base64`. Problems are collected, not thrown, so that a
 * start-up error lists everything that is wrong. A key is never echoed in a problem.
 */
export const parsePublicKeys = (
  value: string,
  problems: string[],
  name = 'AUTH_JWT_PUBLIC_KEYS',
): readonly PublicKey[] => {
  const entries = value.split(',').map((e) => e.trim());
  if (entries.length > MAX_PUBLIC_KEYS) {
    problems.push(`${name}: at most ${String(MAX_PUBLIC_KEYS)} keys`);
  }
  const keys: PublicKey[] = [];
  for (const entry of entries) {
    const at = entry.indexOf(':');
    const kid = at < 0 ? '' : entry.slice(0, at);
    if (!isKid(kid)) {
      problems.push(`${name}: each entry must be <kid>:<base64 key>, kid of 1-32 of A-Za-z0-9._-`);
      continue;
    }
    if (keys.some((k) => k.kid === kid)) {
      problems.push(`${name}: kid "${kid}" is listed twice`);
      continue;
    }
    try {
      keys.push({ kid, key: parsePublicKey(entry.slice(at + 1)) });
    } catch {
      problems.push(`${name}: the key "${kid}" is not a base64 ECDSA P-256 public key (SPKI DER)`);
    }
  }
  return keys;
};
