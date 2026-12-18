import { isKid } from './shared/auth/jwt.js';
import { generateKeyPair } from './shared/auth/keys.js';

/**
 * Development helper: prints a fresh ES256 key pair as environment lines (ADR 0022).
 *   npm run keygen -- [kid]
 * The service needs only AUTH_JWT_PUBLIC_KEYS. The private key is for `npm run token`, goes only
 * into your own untracked .env, and must never be committed or shared. Production keys come from
 * your identity provider, not from here.
 */
const kid = process.argv[2] ?? 'dev-1';
if (!isKid(kid)) {
  process.stderr.write('usage: npm run keygen -- [kid of 1-32 of A-Za-z0-9._-]\n');
  process.exit(2);
}
const { privateKey, publicKey } = generateKeyPair();
process.stdout.write(
  [
    `# for the service (verifies only):`,
    `AUTH_JWT_PUBLIC_KEYS=${kid}:${publicKey}`,
    `# for npm run token (development only, keep secret):`,
    `AUTH_JWT_DEV_KID=${kid}`,
    `AUTH_JWT_DEV_PRIVATE_KEY=${privateKey}`,
    '',
  ].join('\n'),
);
