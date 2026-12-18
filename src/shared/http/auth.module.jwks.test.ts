import { generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { signJwtEs256 } from '../auth/jwt.js';
import { systemClock } from '../clock.js';
import { AUTHENTICATOR, type Authenticator } from './auth.guard.js';
import { AuthModule } from './auth.module.js';

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

describe('AuthModule with a JWKS URL', () => {
  it('verifies ES256 tokens against the keys the issuer publishes over http', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const document = JSON.stringify({
      keys: [{ kty: 'EC', crv: 'P-256', kid: 'issuer-1', ...publicKey.export({ format: 'jwk' }) }],
    });
    server = createServer((_req, res) => res.end(document));
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const url = new URL(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/jwks`);
    const ref = await Test.createTestingModule({
      imports: [
        AuthModule.forRoot(
          { issuer: 'payment-ai', audience: 'payment-ai' },
          { jwks: { url, refreshSeconds: 3600 } },
        ),
      ],
    }).compile();
    const authenticate = ref.get<Authenticator>(AUTHENTICATOR);
    const nowS = Math.floor(systemClock.now().getTime() / 1000);
    const token = signJwtEs256(
      { sub: 'alice', iss: 'payment-ai', aud: 'payment-ai', iat: nowS, exp: nowS + 300 },
      privateKey,
      'issuer-1',
    );

    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- only the headers are read
    const request = { headers: { authorization: `Bearer ${token}` } } as Request;

    expect(await authenticate(request)).toEqual({ userId: 'alice', roles: [] });
  });
});
