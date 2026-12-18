import { mkdtemp, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Global,
  Module,
  StandardSchemaValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { AUTHENTICATOR } from '../../../shared/http/auth.guard.js';
import { headerAuthenticator } from '../../../shared/http/testing/header-authenticator.js';
import { InMemoryRateLimiter } from '../../../shared/rate-limit/limiter.js';
import { RATE_LIMITER } from '../../../shared/rate-limit/tokens.js';
import { KnowledgeModule } from '../knowledge.module.js';
import { BagEmbedder } from '../testing/bag-embedder.js';
import type { Embedder } from '../types.js';

@Global()
@Module({
  providers: [
    // As in the application, where the transfers module registers it for every route.
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: AUTHENTICATOR, useValue: headerAuthenticator },
    { provide: RATE_LIMITER, useFactory: () => new InMemoryRateLimiter(systemClock) },
  ],
  exports: [AUTHENTICATOR, RATE_LIMITER],
})
class TestAuthModule {}

let app: INestApplication;
const http = (): request.Agent => request(app.getHttpServer() as Server);
const operator = (t: request.Test): request.Test =>
  t.set('x-user-id', 'ops-1').set('x-roles', 'operator');

const start = async (embedder: Embedder = new BagEmbedder()): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'docs-http-'));
  await writeFile(
    join(dir, '0012-refunds.md'),
    '# ADR 12: Refunds\n\n## Decision\n\nAn operator may refund a payment once, with a reason.',
  );
  await writeFile(
    join(dir, '0001-ledger.md'),
    '# ADR 1: Ledger\n\n## Decision\n\nEvery transfer is a double entry in the ledger.',
  );
  const ref = await Test.createTestingModule({
    imports: [
      TestAuthModule,
      KnowledgeModule.forRoot(
        { dir, embedding: { baseUrl: 'http://unused/v1', model: 'm' }, minScore: 0.2 },
        embedder,
      ),
    ],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
};
afterEach(async () => {
  await app.close();
});

describe('document search over HTTP', () => {
  describe('with the documents readable', () => {
    beforeEach(() => start());

    it('answers an operator with the passages and where they are, best first', async () => {
      const res = await operator(http().get('/operator/docs/search?q=refund a payment'));

      expect(res.status).toBe(200);
      const items = (res.body as { items: Record<string, unknown>[] }).items;
      expect(items[0]).toMatchObject({
        id: '0012-refunds.md#decision',
        source: '0012-refunds.md',
        title: 'ADR 12: Refunds',
        heading: 'Decision',
        text: 'An operator may refund a payment once, with a reason.',
      });
      expect(typeof items[0]?.['score']).toBe('number');
    });
    it('limits the number of passages', async () => {
      const res = await operator(
        http().get('/operator/docs/search?q=decision transfer refund&limit=1'),
      );

      expect((res.body as { items: unknown[] }).items.length).toBeLessThanOrEqual(1);
    });
    it('refuses questions that are missing, too short, too long or unknown parameters', async () => {
      for (const query of [
        '',
        '?q=a',
        `?q=${'x'.repeat(301)}`,
        '?q=refund&limit=0',
        '?q=refund&limit=11',
        '?q=refund&x=1',
      ]) {
        expect((await operator(http().get(`/operator/docs/search${query}`))).status).toBe(400);
      }
    });
    it('is for operators only', async () => {
      expect((await http().get('/operator/docs/search?q=refund')).status).toBe(401);
      const user = await http().get('/operator/docs/search?q=refund').set('x-user-id', 'alice');
      expect(user.status).toBe(403);
    });
    it('limits how often an operator may search', async () => {
      let last = 200;
      for (let i = 0; i < 31; i += 1) {
        last = (await operator(http().get('/operator/docs/search?q=refund'))).status;
      }

      expect(last).toBe(429);
    });
  });
  describe('with the embedding provider down', () => {
    beforeEach(() =>
      start({ embed: () => Promise.reject(new Error('connection refused to http://secret-host')) }),
    );

    it('answers 503 without saying why', async () => {
      const res = await operator(http().get('/operator/docs/search?q=refund'));

      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'docs_unavailable' });
      expect(JSON.stringify(res.body)).not.toContain('secret-host');
    });
  });
});
