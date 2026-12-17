import {
  BadRequestException,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { isUserId } from '../auth/jwt.js';
import { REVOCATION_STORE, type RevocationStore } from '../auth/revocation.js';
import { systemClock } from '../clock.js';
import { RateLimit, RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { AuthGuard, CurrentUserId, RequireRole, RolesGuard } from './auth.guard.js';

const REVOKE_RATE = { name: 'revoke', limit: 10, windowSeconds: 60 } as const;

/**
 * Ends sessions (ADR 0020). A revocation covers every token issued up to this second, including the
 * one used for the call; a token issued afterwards works again. Revoking never moves money, so one
 * operator is enough and no second approval is needed.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard, RateLimitGuard)
export class RevocationController {
  constructor(@Inject(REVOCATION_STORE) private readonly store: RevocationStore) {}

  /** "Log out everywhere": the caller's own tokens. */
  @Post('auth/revoke')
  @RateLimit(REVOKE_RATE)
  @HttpCode(204)
  async revokeOwn(@CurrentUserId() userId: string): Promise<void> {
    await this.store.revoke(userId, Math.floor(systemClock.now().getTime() / 1000));
  }

  /** A stolen token or a leaving user: an operator ends all sessions of that user. */
  @Post('operator/users/:userId/revoke-tokens')
  @RequireRole('operator')
  @RateLimit(REVOKE_RATE)
  @HttpCode(204)
  async revokeUser(@Param('userId') userId: string): Promise<void> {
    if (!isUserId(userId)) throw new BadRequestException('invalid user id');
    await this.store.revoke(userId, Math.floor(systemClock.now().getTime() / 1000));
  }
}
