import { loadConfig } from './config.js';
import { signJwt, signJwtEs256, type JwtClaims } from './shared/auth/jwt.js';
import { parsePrivateKey } from './shared/auth/keys.js';
import { systemClock } from './shared/clock.js';

/**
 * Development helper: prints a bearer token for a user id, signed with AUTH_JWT_SECRET.
 * In a real system a login service issues these; this stands in for it while there is none.
 *   npm run token -- alice [seconds-valid] [operator]
 * With AUTH_JWT_DEV_PRIVATE_KEY (and AUTH_JWT_DEV_KID) set, the token is ES256, signed with that
 * private key (made by `npm run keygen`); otherwise it is HS256 with AUTH_JWT_SECRET. The private key
 * belongs to this development helper only: the service itself never has it.
 */
const out = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

const [sub, ttlArg, roleArg] = process.argv.slice(2);
const ttl = ttlArg === undefined ? 3600 : Number(ttlArg);
if (
  sub === undefined ||
  !Number.isInteger(ttl) ||
  ttl < 1 ||
  ttl > 86_400 ||
  (roleArg !== undefined && roleArg !== 'operator')
) {
  out('usage: npm run token -- <user-id> [seconds-valid, 1..86400, default 3600] [operator]');
  process.exit(2);
}

const { auth } = loadConfig({
  // Only the token settings matter here.
  MONGODB_URI: 'unused',
  PSP_WEBHOOK_SECRET: 'token-only-not-a-secret',
  ...process.env,
});
const now = Math.floor(systemClock.now().getTime() / 1000);
const claims: JwtClaims = {
  sub,
  iss: auth.issuer,
  aud: auth.audience,
  iat: now,
  exp: now + ttl,
  ...(roleArg === 'operator' ? { roles: ['operator' as const] } : {}),
};
const privateKey = process.env['AUTH_JWT_DEV_PRIVATE_KEY'];
if (privateKey !== undefined && privateKey !== '') {
  out(
    signJwtEs256(claims, parsePrivateKey(privateKey), process.env['AUTH_JWT_DEV_KID'] ?? 'dev-1'),
  );
} else if (auth.secret !== undefined) {
  out(signJwt(claims, auth.secret));
} else {
  out('no signing key: set AUTH_JWT_SECRET, or AUTH_JWT_DEV_PRIVATE_KEY from `npm run keygen`');
  process.exit(2);
}
