import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUserId, FakeAuthGuard } from '../../../shared/http/fake-auth.guard.js';
import { Agent, type AgentResult } from '../agent.js';
import { DraftService, type Draft } from '../drafts.js';
import { UsageLimiter } from '../usage-limiter.js';
import { draftIdSchema, messageSchema } from './schemas.js';

export interface DraftResponse {
  readonly id: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly status: string;
  readonly expiresAt: string;
}

const toDraftResponse = (d: Draft): DraftResponse => ({
  id: d.id,
  fromAccountId: d.fromAccountId,
  toAccountId: d.toAccountId,
  amount: { value: d.amount.amount.toString(), currency: d.amount.currency },
  status: d.status,
  expiresAt: d.expiresAt.toISOString(),
});

const LIMIT_MESSAGES = {
  rate_limited: 'Too many requests. Please wait a moment.',
  daily_budget: 'The daily assistant allowance is used up. Please try again later.',
} as const;

/** Provider failures are a service problem (503); a run that hit its own limits is a normal answer. */
const isServiceFailure = (result: AgentResult): boolean =>
  result.reason === 'model_unavailable' || result.reason === 'model_invalid_response';

@Controller()
@UseGuards(FakeAuthGuard)
export class AssistantController {
  constructor(
    @Inject(Agent) private readonly agent: Agent,
    @Inject(UsageLimiter) private readonly limiter: UsageLimiter,
    @Inject(DraftService) private readonly drafts: DraftService,
  ) {}

  @Post('assistant/messages')
  @HttpCode(200)
  async message(
    @CurrentUserId() userId: string,
    @Body() rawBody: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Record<string, unknown>> {
    const parsed = messageSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; '),
      );
    }

    const acquired = await this.limiter.acquire(userId);
    if (!acquired.ok) {
      response.setHeader('Retry-After', String(acquired.retryAfterSeconds));
      throw new HttpException(
        { statusCode: 429, code: acquired.reason, message: LIMIT_MESSAGES[acquired.reason] },
        429,
      );
    }

    // If the agent throws unexpectedly the full reservation stays charged: the safe direction.
    const result = await this.agent.run({
      userId,
      message: parsed.data.message,
      history: parsed.data.history,
    });
    const totalTokens = result.usage.inputTokens + result.usage.outputTokens;
    await acquired.permit.settle(totalTokens);

    if (isServiceFailure(result)) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'assistant_unavailable',
        message: result.reply,
      });
    }
    return {
      status: result.status,
      reason: result.reason ?? null,
      reply: result.reply,
      drafts: result.drafts.map(toDraftResponse),
      usage: { totalTokens },
    };
  }

  /** The only way money moves on behalf of the assistant: the user's own request, never a tool. */
  @Post('transfer-drafts/:id/confirm')
  @HttpCode(200)
  async confirm(
    @CurrentUserId() userId: string,
    @Param('id') rawId: string,
  ): Promise<Record<string, unknown>> {
    const id = draftIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException('invalid draft id');

    const { transfer, replayed } = await this.drafts.confirm(userId, id.data);
    return {
      replayed,
      transfer: {
        id: transfer.id,
        status: transfer.status,
        fromAccountId: transfer.fromAccountId,
        toAccountId: transfer.toAccountId,
        amount: { value: transfer.amount.amount.toString(), currency: transfer.amount.currency },
        createdAt: transfer.createdAt.toISOString(),
      },
    };
  }
}
