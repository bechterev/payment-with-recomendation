import {
  HttpException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { authenticatedUserId } from '../http/auth.guard.js';
import { reportErrorCode } from '../observability/request-observer.js';
import { assertRule, type RateLimiter, type RateRule } from './limiter.js';
import { RATE_LIMITER } from './tokens.js';

const RATE_RULE_KEY = 'rate-rule';

/** Gives a route its own budget per signed-in user. Use together with AuthGuard, listed before RateLimitGuard. */
export const RateLimit = (rule: RateRule): ReturnType<typeof SetMetadata> => {
  assertRule(rule); // a mistake in a rule stops the application at start-up, not at the first request
  return SetMetadata(RATE_RULE_KEY, rule);
};

/**
 * Counts every attempt of a signed-in user against the route's rule and answers 429 over the limit.
 * It never opens a route when something is wrong: no signed-in user is a 401 and a failing counter
 * store is an error (the service cannot move money without its database anyway).
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<RateRule | undefined>(RATE_RULE_KEY, context.getHandler());
    if (rule === undefined) return true;

    const http = context.switchToHttp();
    const userId = authenticatedUserId(http.getRequest<Request>());
    if (userId === undefined) throw new UnauthorizedException();

    const decision = await this.limiter.hit(userId, rule);
    if (decision.allowed) return true;

    const response = http.getResponse<Response>();
    response.setHeader('Retry-After', String(decision.retryAfterSeconds));
    reportErrorCode(response, 'rate_limited');
    throw new HttpException(
      { statusCode: 429, code: 'rate_limited', message: 'too many requests' },
      429,
    );
  }
}
