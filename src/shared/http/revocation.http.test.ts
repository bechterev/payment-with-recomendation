import type { Server } from 'node:http';
import {
  Controller,
  Get,
  Module,
  UseGuards,
  type DynamicModule,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { signJwt, signJwtEs256, type PublicKey } from '../auth/jwt.js';
import {
  InMemoryRevocationStore,
  REVOCATION_STORE,
  type RevocationStore,
} from '../auth/revocation.js';
import { systemClock } from '../clock.js';
import { InMemoryRateLimiter } from '../rate-limit/limiter.js';
import { RATE_LIMITER } from '../rate-limit/tokens.js';
import { AuthGuard, CurrentUserId } from './auth.guard.js';
import { AuthModule } from './auth.module.js';
import { RevocationModule } from './revocation.module.js';

const SECRET = 'revocation-test-secret-0123456789-abcdef';
const OLD_SECRET = 'rotated-out-secret-0123456789-abcdefghi';
const NOW_S = Math.floor(systemClock.now().getTime() / 1000);
const rules = { secret: SECRET, issuer: 'payment-ai', audience: 'payment-ai' };

/** A token issued `offset` seconds from now (a later offset stands for a login after the revocation). */
const bearer = (
  sub: string,
  offset = 0,
  roles: readonly 'operator'[] = [],
  secret = SECRET,
): string =>
  `Bearer ${signJwt(
    {
      sub,
      iss: 'payment-ai',
      aud: 'payment-ai',
      iat: NOW_S + offset,
      exp: NOW_S + 300,
      ...(roles.length > 0 ? { roles } : {}),
    },
    secret,
  )}`;

@Controller('whoami')
@UseGuards(AuthGuard)
class WhoAmIController {
  @Get()
  whoami(@CurrentUserId() userId: string): { userId: string } {
    return { userId };
  }
}
@Module({ controllers: [WhoAmIController] })
class ProbeModule {}

/** Stands in for the persistence module: a global home for the store and the limiter. */
@Module({})
class TestStoresModule {}
const stores = (revocations: RevocationStore): DynamicModule => ({
  module: TestStoresModule,
  global: true,
  providers: [
    { provide: REVOCATION_STORE, useValue: revocations },
    { provide: RATE_LIMITER, useValue: new InMemoryRateLimiter(systemClock) },
  ],
  exports: [REVOCATION_STORE, RATE_LIMITER],
});

let app: INestApplication;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const whoami = (token: string): request.Test => http().get('/whoami').set('Authorization', token);

const start = async (
  revocations: RevocationStore,
  over: { previousSecrets?: readonly string[]; publicKeys?: readonly PublicKey[] } = {},
): Promise<void> => {
  const ref = await Test.createTestingModule({
    imports: [
      stores(revocations),
      AuthModule.forRoot({ ...rules, ...over }, { requireRevocation: true }),
      RevocationModule,
      ProbeModule,
    ],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
};

beforeEach(async () => {
  await start(new InMemoryRevocationStore());
});
afterEach(async () => {
  await app.close();
});

describe('a user ends their own sessions', () => {
  it('stops every token issued so far, and only theirs', async () => {
    await whoami(bearer('alice')).expect(200);

    await http().post('/auth/revoke').set('Authorization', bearer('alice')).expect(204);

    await whoami(bearer('alice')).expect(401);
    await whoami(bearer('alice', -10)).expect(401);
    await whoami(bearer('bob')).expect(200);
  });
  it('lets a token issued after the revocation work: a new login', async () => {
    await http().post('/auth/revoke').set('Authorization', bearer('alice')).expect(204);

    await whoami(bearer('alice', 5)).expect(200);
  });
  it('needs a valid token', async () => {
    await http().post('/auth/revoke').expect(401);
    await http().post('/auth/revoke').set('Authorization', 'Bearer nonsense').expect(401);
  });
  it('is limited per user', async () => {
    for (let i = 0; i < 10; i += 1) {
      await http()
        .post('/auth/revoke')
        .set('Authorization', bearer('alice', 5 + i))
        .expect(204);
    }

    await http().post('/auth/revoke').set('Authorization', bearer('alice', 20)).expect(429);
  });
});

describe('an operator ends the sessions of another user', () => {
  const operator = (): string => bearer('ops-1', 0, ['operator']);

  it('stops that user and nobody else', async () => {
    await http()
      .post('/operator/users/alice/revoke-tokens')
      .set('Authorization', operator())
      .expect(204);

    await whoami(bearer('alice')).expect(401);
    await whoami(bearer('bob')).expect(200);
    await whoami(operator()).expect(200);
  });
  it('is closed to ordinary users and to nobody', async () => {
    await http()
      .post('/operator/users/alice/revoke-tokens')
      .set('Authorization', bearer('bob'))
      .expect(403);
    await http().post('/operator/users/alice/revoke-tokens').expect(401);

    await whoami(bearer('alice')).expect(200);
  });
  it('refuses an id that is not a user id, including internal ones', async () => {
    await http()
      .post('/operator/users/system:psp/revoke-tokens')
      .set('Authorization', operator())
      .expect(400);
    await http()
      .post('/operator/users/a%20b/revoke-tokens')
      .set('Authorization', operator())
      .expect(400);
  });
});

describe('failing safe', () => {
  it('answers an error, not access, when the revocation store is down', async () => {
    await app.close();
    await start({
      revokedUntil: () => Promise.reject(new Error('store down')),
      revoke: () => Promise.resolve(),
    });

    await whoami(bearer('alice')).expect(500);
  });
  it('refuses to start without a store when the application asks for one', async () => {
    await expect(
      Test.createTestingModule({
        imports: [AuthModule.forRoot(rules, { requireRevocation: true })],
      }).compile(),
    ).rejects.toThrow();
  });
});

describe('key rotation', () => {
  it('accepts tokens signed with a previous secret only while it is configured', async () => {
    await whoami(bearer('alice', 0, [], OLD_SECRET)).expect(401);

    await app.close();
    await start(new InMemoryRevocationStore(), { previousSecrets: [OLD_SECRET] });

    await whoami(bearer('alice', 0, [], OLD_SECRET)).expect(200);
    await whoami(bearer('alice')).expect(200);
  });
  it('still revokes tokens signed with a previous secret', async () => {
    await app.close();
    await start(new InMemoryRevocationStore(), { previousSecrets: [OLD_SECRET] });

    await http().post('/auth/revoke').set('Authorization', bearer('alice')).expect(204);

    await whoami(bearer('alice', 0, [], OLD_SECRET)).expect(401);
  });
});

describe('asymmetric tokens', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const es256 = (sub: string, offset = 0): string =>
    `Bearer ${signJwtEs256({ sub, iss: 'payment-ai', aud: 'payment-ai', iat: NOW_S + offset, exp: NOW_S + 300 }, privateKey, 'k1')}`;

  beforeEach(async () => {
    await app.close();
    await start(new InMemoryRevocationStore(), { publicKeys: [{ kid: 'k1', key: publicKey }] });
  });

  it('signs a user in, and can be revoked like any other token', async () => {
    await whoami(es256('alice')).expect(200);

    await http().post('/auth/revoke').set('Authorization', es256('alice')).expect(204);

    await whoami(es256('alice')).expect(401);
    await whoami(es256('alice', 5)).expect(200);
  });
});
