import {
  Controller,
  Get,
  Inject,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, RequireRole, RolesGuard } from '../../../shared/http/auth.guard.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { DocsSearch, DocsUnavailableError } from '../docs-search.js';
import type { DocHit } from '../types.js';
import { DOCS_RATE_RULE } from './rate-rules.js';

export const docsQuerySchema = z.strictObject({
  q: z.string().trim().min(2).max(300),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});
export type DocsQuery = z.output<typeof docsQuerySchema>;

/**
 * Where in the project's own documents (the ADRs) an answer is, for operators (ADR 0029). It returns the
 * passages, not an answer: a person reads the source, nothing is made up.
 */
@Controller('operator/docs')
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class DocsController {
  constructor(@Inject(DocsSearch) private readonly docs: DocsSearch) {}

  @Get('search')
  @RequireRole('operator')
  @RateLimit(DOCS_RATE_RULE)
  async search(@Query({ schema: docsQuerySchema }) query: DocsQuery): Promise<{ items: DocHit[] }> {
    try {
      return { items: await this.docs.search(query.q, query.limit) };
    } catch (error) {
      if (error instanceof DocsUnavailableError) {
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: 'docs_unavailable',
          message: 'document search is not available right now',
        });
      }
      throw error;
    }
  }
}
