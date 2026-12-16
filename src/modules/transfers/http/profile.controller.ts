import { Body, Controller, Get, Inject, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUserId } from '../../../shared/http/auth.guard.js';
import { AccountNotFoundError } from '../errors.js';
import { formatAccountNumber } from '../account-number.js';
import { maskName } from '../profile.js';
import type { AccountRepository, ProfileRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY, PROFILE_REPOSITORY } from '../tokens.js';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { RATE_RULES } from './rate-rules.js';
import { lookupQuerySchema, profileSchema, type LookupQuery, type ProfileBody } from './schemas.js';

@Controller()
@UseGuards(AuthGuard, RateLimitGuard)
export class ProfileController {
  constructor(
    @Inject(PROFILE_REPOSITORY) private readonly profiles: ProfileRepository,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
  ) {}

  @Get('profile')
  async get(@CurrentUserId() userId: string): Promise<{ displayName: string | null }> {
    return { displayName: (await this.profiles.get(userId)) ?? null };
  }

  @Put('profile')
  @RateLimit(RATE_RULES.profile)
  async set(
    @CurrentUserId() userId: string,
    @Body({ schema: profileSchema }) body: ProfileBody,
  ): Promise<{ displayName: string }> {
    await this.profiles.set(userId, body.displayName);
    return { displayName: body.displayName };
  }

  /**
   * Confirmation of payee: who is behind this number? Only the masked name, the currency and the
   * number itself are returned; never an internal id, an owner id or a balance.
   */
  @Get('accounts/lookup')
  @RateLimit(RATE_RULES.lookup)
  async lookup(
    @Query({ schema: lookupQuerySchema }) query: LookupQuery,
  ): Promise<{ number: string; currency: string; holder?: string }> {
    const account = await this.accounts.findByNumber(query.number);
    if (account?.kind !== 'wallet') throw new AccountNotFoundError('recipient');
    const name = await this.profiles.get(account.ownerId);
    return {
      number: formatAccountNumber(query.number),
      currency: account.currency,
      ...(name === undefined ? {} : { holder: maskName(name) }),
    };
  }
}
