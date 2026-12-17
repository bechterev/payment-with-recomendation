import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Clock } from '../clock.js';
import { authenticatedUserId } from '../http/auth.guard.js';
import type { Counter, Histogram } from './registry.js';
import { withRequestId } from './request-context.js';

export type LogSink = (line: string) => void;

/** Standard output, one JSON object per line. */
export const stdoutSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

export interface ObserverDeps {
  readonly clock: Clock;
  readonly sink: LogSink;
  readonly requests: Counter;
  readonly durations: Histogram;
  readonly errors: Counter;
  readonly newId?: () => string;
  /** Monotonic nanoseconds, for durations. */
  readonly nanos?: () => bigint;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
/** Probes are counted but not logged: one line every few seconds says nothing. */
const QUIET_ROUTES = new Set(['/health', '/health/ready', '/metrics']);
export const ERROR_CODE_KEY = 'errorCode';

/** What the rest of the code is allowed to attach to a response for the log and the metrics. */
export const reportErrorCode = (response: Response, code: string): void => {
  response.locals[ERROR_CODE_KEY] = code;
};

/**
 * One structured log line and a few metrics per request.
 * Only the method, the ROUTE PATTERN (never the real path), the status, the duration, the request id and
 * the user id are recorded: no query string, headers, cookies, bodies or error messages.
 */
export const requestObserver = (deps: ObserverDeps) => {
  const newId = deps.newId ?? ((): string => randomUUID());
  const nanos = deps.nanos ?? ((): bigint => process.hrtime.bigint());

  return (request: Request, response: Response, next: NextFunction): void => {
    const incoming = request.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : newId();
    response.setHeader('x-request-id', requestId);
    const started = nanos();

    response.on('finish', () => {
      const seconds = Number(nanos() - started) / 1e9;
      const route = request.route === undefined ? 'unmatched' : routeOf(request);
      const method = METHODS.has(request.method) ? request.method : 'OTHER';
      const status = response.statusCode;
      deps.requests.inc({ method, route, status: String(status) });
      deps.durations.observe({ method, route }, seconds);
      const code: unknown = response.locals[ERROR_CODE_KEY];
      if (typeof code === 'string') deps.errors.inc({ code });

      if (QUIET_ROUTES.has(route)) return;
      const userId = authenticatedUserId(request);
      deps.sink(
        JSON.stringify({
          ts: deps.clock.now().toISOString(),
          level: status >= 500 ? 'error' : 'info',
          msg: 'request',
          requestId,
          method,
          route,
          status,
          durationMs: Math.round(seconds * 1000 * 100) / 100,
          ...(userId === undefined ? {} : { userId }),
          ...(typeof code === 'string' ? { code } : {}),
        }),
      );
    });
    // Everything the request does from here on can read its id (see request-context.ts).
    withRequestId(requestId, next);
  };
};

const routeOf = (request: Request): string => {
  const path: unknown = (request.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? `${request.baseUrl}${path}` : 'unmatched';
};
