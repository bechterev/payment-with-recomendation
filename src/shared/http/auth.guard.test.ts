import type { Server } from 'node:http';
import { Controller, Get, UseGuards, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signJwt } from '../auth/jwt.js';
import { systemClock } from '../clock.js';
import { AuthGuard, CurrentUserId } from './auth.guard.js';
import { AuthModule } from './auth.module.js';

const SECRET = 'guard-test-secret-0123456789-abcdefghijkl';
const NOW_S = Math.floor(systemClock.now().getTime() / 1000);

@Controller('whoami')
@UseGuards(AuthGuard)
class WhoAmIController {
  @Get()
  whoami(@CurrentUserId() userId: string): { userId: string } {
    return { userId };
  }
  /** A route that never asks for the user id: the guard alone must keep it closed. */
  @Get('ping')
  ping(): { ok: true } {
    return { ok: true };
  }
}

let app: INestApplication;
const token = (over: Partial<Parameters<typeof signJwt>[0]> = {}, secret = SECRET): string =>
  signJwt(
    { sub: 'alice', iss: 'payment-ai', aud: 'payment-ai', iat: NOW_S, exp: NOW_S + 300, ...over },
    secret,
  );
const call = (headers: Record<string, string> = {}): request.Test => {
  const req = request(app.getHttpServer() as Server).get('/whoami');
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req;
};

beforeEach(async () => {
  const ref = await Test.createTestingModule({
    imports: [AuthModule.forRoot({ secret: SECRET, issuer: 'payment-ai', audience: 'payment-ai' })],
    controllers: [WhoAmIController],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('AuthGuard with bearer tokens', () => {
  it('lets a valid token through and hands the subject to the handler', async () => {
    const res = await call({ authorization: `Bearer ${token()}` });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: 'alice' });
  });
  it('keeps a route closed even when its handler never reads the user', async () => {
    const res = await request(app.getHttpServer() as Server).get('/whoami/ping');

    expect(res.status).toBe(401);
  });
  it('accepts the scheme in any letter case', async () => {
    expect((await call({ authorization: `bearer ${token()}` })).status).toBe(200);
  });

  it.each([
    ['no credentials', {}],
    ['the old x-user-id header', { 'x-user-id': 'alice' }],
    ['x-user-id next to a bad token', { 'x-user-id': 'alice', authorization: 'Bearer nope' }],
    ['another scheme', { authorization: `Basic ${Buffer.from('alice:pw').toString('base64')}` }],
    ['an empty bearer', { authorization: 'Bearer ' }],
    ['a token followed by junk', { authorization: `Bearer ${token()} extra` }],
    ['two spaces after the scheme', { authorization: `Bearer  ${token()}` }],
    ['the token without the scheme', { authorization: token() }],
  ])('answers 401 for %s', async (_name, headers) => {
    const res = await call(headers);

    expect(res.status).toBe(401);
    expect(res.body).not.toHaveProperty('userId');
  });

  it('answers 401 for an expired token, a foreign signature, a foreign audience and an internal actor', async () => {
    const bad = [
      token({ exp: NOW_S - 1 }),
      token({}, 'another-secret-another-secret-another-one'),
      token({ aud: 'someone-else' }),
      token({ iss: 'someone-else' }),
    ];
    for (const t of bad) expect((await call({ authorization: `Bearer ${t}` })).status).toBe(401);
    // signJwt refuses `system:*` itself, so the verifier's own refusal is covered in jwt.test.ts.
    expect(() => token({ sub: 'system:psp' })).toThrow();
  });

  it('does not leak why a token was refused', async () => {
    const expired = await call({ authorization: `Bearer ${token({ exp: NOW_S - 1 })}` });
    const garbage = await call({ authorization: 'Bearer garbage' });

    expect(expired.body).toEqual(garbage.body);
  });
});
