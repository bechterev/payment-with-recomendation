import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import type { RequestHandler } from 'express';
import { systemClock } from '../clock.js';
import { HealthController, MetricsController } from './observability.controllers.js';
import { MetricsRegistry } from './registry.js';
import { requestObserver, type LogSink } from './request-observer.js';

const OBSERVER = Symbol('REQUEST_OBSERVER');

export interface ObservabilityOptions {
  /** Where log lines go. Default: standard output, one JSON object per line. */
  readonly sink?: LogSink;
  readonly newId?: () => string;
}

const stdout: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

@Global()
@Module({})
export class ObservabilityModule implements NestModule {
  constructor(@Inject(OBSERVER) private readonly observer: RequestHandler) {}

  static forRoot(options: ObservabilityOptions = {}): DynamicModule {
    return {
      module: ObservabilityModule,
      controllers: [MetricsController, HealthController],
      providers: [
        { provide: MetricsRegistry, useFactory: (): MetricsRegistry => new MetricsRegistry() },
        {
          provide: OBSERVER,
          inject: [MetricsRegistry],
          useFactory: (registry: MetricsRegistry): RequestHandler =>
            requestObserver({
              clock: systemClock,
              sink: options.sink ?? stdout,
              ...(options.newId === undefined ? {} : { newId: options.newId }),
              requests: registry.counter(
                'http_requests_total',
                'HTTP requests by route pattern and status.',
                ['method', 'route', 'status'],
              ),
              durations: registry.histogram(
                'http_request_duration_seconds',
                'HTTP request duration by route pattern.',
                ['method', 'route'],
                [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5],
              ),
              errors: registry.counter(
                'domain_errors_total',
                'Expected domain errors by stable error code.',
                ['code'],
              ),
            }),
        },
      ],
      exports: [MetricsRegistry],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(this.observer).forRoutes('*');
  }
}
