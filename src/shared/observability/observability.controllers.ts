import {
  Controller,
  Get,
  Header,
  Inject,
  Optional,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, RequireRole, RolesGuard } from '../http/auth.guard.js';
import { MetricsRegistry } from './registry.js';
import { READINESS_CHECK, type ReadinessCheck } from './tokens.js';

/** Prometheus scrape endpoint. Metrics say what the service is doing, so only operators may read them. */
@Controller('metrics')
@UseGuards(AuthGuard, RolesGuard)
export class MetricsController {
  constructor(@Inject(MetricsRegistry) private readonly registry: MetricsRegistry) {}

  @Get()
  @RequireRole('operator')
  @Header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
  scrape(): string {
    return this.registry.render();
  }
}

@Controller('health')
export class HealthController {
  constructor(@Optional() @Inject(READINESS_CHECK) private readonly ready?: ReadinessCheck) {}

  /** Liveness: the process answers. No dependencies, no login. */
  @Get()
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: the database answers. A failure says nothing about why. */
  @Get('ready')
  async readiness(): Promise<{ status: 'ready' }> {
    const ok = this.ready === undefined ? true : await this.ready().catch(() => false);
    if (!ok) throw new ServiceUnavailableException({ status: 'unavailable' });
    return { status: 'ready' };
  }
}
