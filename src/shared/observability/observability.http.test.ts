import type { Server } from 'node:http';
import {
  Controller,
  Get,
  Logger,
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
import { AppLogger } from './app-logger.js';
import { ObservabilityModule } from './observability.module.js';
import { READINESS_CHECK } from './tokens.js';

@Controller('things')
@UseGuards(AuthGuard)
class ThingsController {
  @Get('trace/log')
  async trace(): Promise<{ ok: true }> {
    await new Promise((resolve) => setTimeout(resolve, 1));
    new Logger('Probe').log('inside the handler');
    return { ok: true };
  }
  @Get(':id')
  one(): { ok: true } {
    return { ok: true };
  }
  @Post()
  create(): never {
    throw new Error('secret database detail');
  }
}

/** Stand-ins for what production provides globally: the authenticator and the readiness check. */
@Global()
@Module({
  providers: [
    { provide: AUTHENTICATOR, useValue: headerAuthenticator },
    {
      provide: READINESS_CHECK,
      useValue: (): Promise<boolean> =>
        ready === 'throws'
          ? Promise.reject(new Error('mongo is down: secret-host'))
          : Promise.resolve(ready),
    },
  ],
  exports: [AUTHENTICATOR, READINESS_CHECK],
})
class SurroundingsModule {}

let app: INestApplication;
let lines: string[];
let ready: boolean | 'throws';
const http = (): request.Agent => request(app.getHttpServer() as Server);
const logged = (): Record<string, unknown>[] =>
  lines.map((l) => JSON.parse(l) as Record<string, unknown>);
const lastLog = (): Record<string, unknown> => logged().at(-1) ?? {};
/** The finish event can land just after the response body: wait for the line to appear. */
const settle = async (count: number): Promise<void> => {
  for (let i = 0; i < 50 && lines.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

beforeEach(async () => {
  lines = [];
  ready = true;
  let n = 0;
  const ref = await Test.createTestingModule({
    imports: [
      SurroundingsModule,
      ObservabilityModule.forRoot({
        sink: (line) => lines.push(line),
        newId: () => `generated-id-${String((n += 1))}`,
      }),
    ],
    controllers: [ThingsController],
  }).compile();
  app = ref.createNestApplication();
  app.useLogger(false);
  await app.init();
});
afterEach(async () => {
  await app.close();
});

describe('request id in other log lines', () => {
  it('puts the id of the request on lines written while it is handled', async () => {
    Logger.overrideLogger(new AppLogger((line) => lines.push(line), { now: () => new Date(0) }));

    const res = await http().get('/things/trace/log').set('x-user-id', 'alice');
    await settle(2);
    Logger.overrideLogger(false);

    const inside = logged().find((l) => l['msg'] === 'inside the handler');
    expect(inside).toMatchObject({ context: 'Probe', requestId: res.headers['x-request-id'] });
  });
});

describe('request id', () => {
  it('generates one, returns it in a header and writes it into the log line', async () => {
    const res = await http().get('/things/1').set('x-user-id', 'alice');
    await settle(1);

    expect(res.headers['x-request-id']).toBe('generated-id-1');
    expect(lastLog()).toMatchObject({ requestId: 'generated-id-1' });
  });
  it('keeps a well-formed id sent by the caller, so a trace can span services', async () => {
    const res = await http()
      .get('/things/1')
      .set('x-user-id', 'alice')
      .set('x-request-id', 'trace-abc-12345');

    expect(res.headers['x-request-id']).toBe('trace-abc-12345');
  });
  it.each(['short', 'has spaces in it ok', 'x'.repeat(65), '<script>alert(1)</script>'])(
    'replaces a malformed incoming id (%j), so a caller cannot inject into logs or headers',
    async (id) => {
      const res = await http().get('/things/1').set('x-user-id', 'alice').set('x-request-id', id);

      expect(String(res.headers['x-request-id'])).toMatch(/^generated-id-\d+$/);
    },
  );
});

describe('request log', () => {
  it('writes one JSON line per request with the route pattern, status and duration', async () => {
    await http().get('/things/12345').set('x-user-id', 'alice');
    await settle(1);

    expect(lines).toHaveLength(1);
    expect(lastLog()).toMatchObject({
      level: 'info',
      msg: 'request',
      method: 'GET',
      route: '/things/:id',
      status: 200,
      userId: 'alice',
    });
    expect(typeof lastLog()['durationMs']).toBe('number');
    expect(typeof lastLog()['ts']).toBe('string');
  });
  it('logs the route pattern, never the real ids or the query string', async () => {
    await http()
      .get('/things/very-secret-id-9?number=999999999951&token=abc')
      .set('x-user-id', 'alice');
    await settle(1);

    expect(lines.join('\n')).not.toMatch(/very-secret-id-9|999999999951|token=abc/);
  });
  it('never logs credentials, headers or bodies', async () => {
    await http()
      .post('/things')
      .set('x-user-id', 'alice')
      .set('authorization', 'Bearer eyJ.super.secret')
      .set('cookie', 'session=top-secret')
      .send({ password: 'hunter2', toAccountNumber: '999999999951' });
    await settle(1);

    expect(lines.join('\n')).not.toMatch(/eyJ|top-secret|hunter2|999999999951|secret database/);
  });
  it('marks a server error as level error without leaking its message', async () => {
    const res = await http().post('/things').set('x-user-id', 'alice');
    await settle(1);

    expect(res.status).toBe(500);
    expect(lastLog()).toMatchObject({ level: 'error', status: 500, route: '/things' });
  });
  it('logs a refused request without a user, with the status', async () => {
    await http().get('/things/1');
    await settle(1);

    expect(lastLog()).toMatchObject({ status: 401, route: '/things/:id' });
    expect(lastLog()).not.toHaveProperty('userId');
  });
  it('labels unknown paths "unmatched", whatever was requested', async () => {
    await http().get('/no/such/path/with-an-id-1234');
    await settle(1);

    expect(lastLog()).toMatchObject({ status: 404, route: 'unmatched' });
    expect(lines.join('\n')).not.toContain('with-an-id-1234');
  });
});

describe('GET /metrics', () => {
  const metrics = (roles = 'operator', user: string | null = 'ops'): request.Test => {
    const req = http().get('/metrics');
    if (user !== null) void req.set('x-user-id', user);
    if (roles !== '') void req.set('x-roles', roles);
    return req;
  };

  it('is for operators only: 401 without a user, 403 without the role', async () => {
    expect((await metrics('', null)).status).toBe(401);
    expect((await metrics('')).status).toBe(403);
  });
  it('counts requests by method, route pattern and status, and times them', async () => {
    await http().get('/things/1').set('x-user-id', 'alice');
    await http().get('/things/2').set('x-user-id', 'alice');
    await http().get('/things/3');

    const res = await metrics();

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain(
      'http_requests_total{method="GET",route="/things/:id",status="200"} 2',
    );
    expect(res.text).toContain(
      'http_requests_total{method="GET",route="/things/:id",status="401"} 1',
    );
    expect(res.text).toContain(
      'http_request_duration_seconds_count{method="GET",route="/things/:id"} 3',
    );
    expect(res.text).not.toMatch(/things\/1|things\/2/);
  });
  it('does not turn arbitrary paths or methods into new series', async () => {
    for (let i = 0; i < 5; i += 1) await http().get(`/random/${String(i)}`);
    await http().put('/random').send({});

    const res = await metrics();

    expect(res.text).toContain('method="GET",route="unmatched",status="404"} 5');
    expect(res.text).toContain('method="PUT",route="unmatched",status="404"} 1');
    expect(res.text).not.toMatch(/random/);
  });
});

describe('health', () => {
  it('answers liveness without a login', async () => {
    const res = await http().get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
  it('answers readiness 200 when the dependency is up', async () => {
    expect((await http().get('/health/ready')).status).toBe(200);
  });
  it.each([false, 'throws'] as const)(
    'answers readiness 503 when the check says %j, without details',
    async (state) => {
      ready = state;

      const res = await http().get('/health/ready');

      expect(res.status).toBe(503);
      expect(JSON.stringify(res.body)).not.toMatch(/mongo|secret-host/);
    },
  );
  it('keeps the health routes out of the request log noise but still counts them', async () => {
    await http().get('/health');
    await settle(1);

    expect(lines).toHaveLength(0);
    const res = await http().get('/metrics').set('x-user-id', 'ops').set('x-roles', 'operator');
    expect(res.text).toContain('route="/health"');
  });
});
