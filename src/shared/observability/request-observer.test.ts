import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { MetricsRegistry } from './registry.js';
import { requestObserver } from './request-observer.js';

const run = (method: string): string => {
  const registry = new MetricsRegistry();
  const observe = requestObserver({
    clock: { now: () => new Date(0) },
    sink: () => undefined,
    requests: registry.counter('r_total', 'R.', ['method', 'route', 'status']),
    durations: registry.histogram('d_seconds', 'D.', ['method', 'route'], [1]),
    errors: registry.counter('e_total', 'E.', ['code']),
  });
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    locals: {},
    setHeader: () => undefined,
  });
  observe(
    { method, headers: {} } as unknown as Request,
    response as unknown as Response,
    () => undefined,
  );
  response.emit('finish');
  return registry.render();
};

describe('requestObserver', () => {
  it('keeps real methods as they are', () => {
    expect(run('PATCH')).toContain('method="PATCH"');
  });
  it('folds any other method into OTHER, so a caller cannot create series', () => {
    const out = run('X-MADE-UP-METHOD');

    expect(out).toContain('method="OTHER"');
    expect(out).not.toContain('MADE-UP');
  });
});
