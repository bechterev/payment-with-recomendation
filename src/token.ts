import { loadConfig } from './config.js';
import { signJwt } from './shared/auth/jwt.js';
import { systemClock } from './shared/clock.js';

/**
 * Development helper: prints a bearer token for a user id, signed with AUTH_JWT_SECRET.
 * In a real system a login service issues these; this stands in for it while there is none.
 *   npm run token -- alice [seconds-valid] [operator]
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
out(
  signJwt(
    {
      sub,
      iss: auth.issuer,
      aud: auth.audience,
      iat: now,
      exp: now + ttl,
      ...(roleArg === 'operator' ? { roles: ['operator' as const] } : {}),
    },
    auth.secret,
  ),
);
