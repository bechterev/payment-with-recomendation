import type { Server } from 'node:http';
import {
  Controller,
  Get,
  Global,
  Module,
  Post,
  UseGuards,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTHENTICATOR, AuthGuard } from '../http/auth.guard.js';
import { headerAuthenticator } from '../http/testing/header-authenticator.js';
import { InMemoryRateLimiter, type RateLimiter } from './limiter.js';
import { RateLimit, RateLimitGuard } from './rate-limit.guard.js';
import { RATE_LIMITER } from './tokens.js';

@Controller('things')
@UseGuards(AuthGuard, RateLimitGuard)
class ThingsController {
  @Get('limited')
  @RateLimit({ name: 'things', limit: 2, windowSeconds: 60 })
  limited(): { ok: true } {
    return { ok: true };
  }
  @Post('limited')
  @RateLimit({ name: 'writes', limit: 1, windowSeconds: 60 })
  write(): { ok: true } {
    return { ok: true };
  }
  @Get('free')
  free(): { ok: true } {
    return { ok: true };
  }
}

/** Misconfigured on purpose: the rate guard without the auth guard in front of it. */
@Controller('naked')
@UseGuards(RateLimitGuard)
class NakedController {
  @Get()
  @RateLimit({ name: 'naked', limit: 5, windowSeconds: 60 })
  one(): { ok: true } {
    return { ok: true };
  }
}

const now = { value: 1_000 };
let limiter: RateLimiter;

@Global()
@Module({
  providers: [
    { provide: AUTHENTICATOR, useValue: headerAuthenticator },
    { provide: RATE_LIMITER, useFactory: (): RateLimiter => limiter },
  ],
  exports: [AUTHENTICATOR, RATE_LIMITER],
})
class SurroundingsModule {}

let app: INestApplication;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const as = (user: string, req: request.Test): request.Test => req.set('x-user-id', user);

const start = async (): Promise<void> => {
  const ref = await Test.createTestingModule({
    imports: [SurroundingsModule],
    controllers: [ThingsController, NakedController],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
};

beforeEach(async () => {
  now.value = 1_000;
  limiter = new InMemoryRateLimiter({ now: () => new Date(now.value) });
  await start();
});
afterEach(async () => {
  await app.close();
});

describe('RateLimitGuard', () => {
  it('lets a user through up to the limit, then answers 429 with Retry-After', async () => {
    const first = await as('alice', http().get('/things/limited'));
    const second = await as('alice', http().get('/things/limited'));
    const third = await as('alice', http().get('/things/limited'));

    expect([first.status, second.status, third.status]).toEqual([200, 200, 429]);
    expect(third.headers['retry-after']).toBe('59');
    expect(third.body).toEqual({
      statusCode: 429,
      code: 'rate_limited',
      message: 'too many requests',
    });
  });
  it('counts per user: one user hitting the limit does not block another', async () => {
    for (let i = 0; i < 3; i += 1) await as('alice', http().get('/things/limited'));

    expect((await as('bob', http().get('/things/limited'))).status).toBe(200);
  });
  it('gives each route its own budget', async () => {
    for (let i = 0; i < 3; i += 1) await as('alice', http().get('/things/limited'));

    expect((await as('alice', http().post('/things/limited'))).status).toBe(201);
    expect((await as('alice', http().post('/things/limited'))).status).toBe(429);
  });
  it('does not limit a route without a rule', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1)
      statuses.push((await as('alice', http().get('/things/free'))).status);

    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
  });
  it('refills the budget when the window is over', async () => {
    for (let i = 0; i < 3; i += 1) await as('alice', http().get('/things/limited'));

    now.value = 60_000;

    expect((await as('alice', http().get('/things/limited'))).status).toBe(200);
  });
  it('answers 401 to an unsigned request and does not spend anyone’s budget on it', async () => {
    for (let i = 0; i < 4; i += 1) {
      expect((await http().get('/things/limited')).status).toBe(401);
    }

    expect((await as('alice', http().get('/things/limited'))).status).toBe(200);
  });
  it('fails closed when it runs without a signed-in user', async () => {
    expect((await http().get('/naked').set('x-user-id', 'alice')).status).toBe(401);
  });
  it('fails closed when the counter store is down: an error, not an open door', async () => {
    await app.close();
    limiter = { hit: () => Promise.reject(new Error('mongo is down')) };
    await start();

    expect((await as('alice', http().get('/things/limited'))).status).toBe(500);
  });
});
