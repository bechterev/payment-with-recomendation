import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  Param,
  Post,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { RateLimit, RateLimitGuard } from '../../../shared/rate-limit/rate-limit.guard.js';
import { AuthGuard, CurrentUserId } from '../../../shared/http/auth.guard.js';
import { formatAccountNumber } from '../../transfers/index.js';
import { Agent, type AgentResult } from '../agent.js';
import { DraftService, type Draft } from '../drafts.js';
import { UsageLimiter } from '../usage-limiter.js';
import { draftIdSchema, messageSchema } from './schemas.js';

export interface DraftResponse {
  readonly id: string;
  readonly fromAccountId: string;
  /** The recipient's public number, in groups of four. The internal id is never shown. */
  readonly toAccountNumber: string;
  /** Masked name of the recipient, when they have set one. */
  readonly toHolder?: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly status: string;
  readonly expiresAt: string;
}

const toDraftResponse = (d: Draft): DraftResponse => ({
  id: d.id,
  fromAccountId: d.fromAccountId,
  toAccountNumber: formatAccountNumber(d.toAccountNumber),
  ...(d.toHolder === undefined ? {} : { toHolder: d.toHolder }),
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

/** Confirming a draft moves money, so it gets its own budget (the chat itself has the assistant's usage limiter). */
const CONFIRM_RATE = { name: 'confirm', limit: 30, windowSeconds: 60 } as const;

@Controller()
@UseGuards(AuthGuard, RateLimitGuard)
export class AssistantController {
  private readonly logger = new Logger('Assistant');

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
    this.logRun(userId, result);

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

  /**
   * One line per run, for debugging models. Deliberately without the user's text, the model's text,
   * tool arguments or results: those can hold personal or financial data.
   */
  private logRun(userId: string, result: AgentResult): void {
    const tools = result.trace
      .map((t) => `${t.tool}:${t.status}${t.code === undefined ? '' : `(${t.code})`}`)
      .join(',');
    this.logger.log(
      `assistant run user=${userId} status=${result.status} reason=${result.reason ?? '-'} ` +
        `drafts=${String(result.drafts.length)} modelCalls=${String(result.usage.modelCalls)} ` +
        `tokens=${String(result.usage.inputTokens)}/${String(result.usage.outputTokens)} ` +
        `tools=[${tools}]`,
    );
  }

  /** The only way money moves on behalf of the assistant: the user's own request, never a tool. */
  @Post('transfer-drafts/:id/confirm')
  @RateLimit(CONFIRM_RATE)
  @HttpCode(200)
  async confirm(
    @CurrentUserId() userId: string,
    @Param('id') rawId: string,
  ): Promise<Record<string, unknown>> {
    const id = draftIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException('invalid draft id');

    const { transfer, replayed, toAccountNumber } = await this.drafts.confirm(userId, id.data);
    return {
      replayed,
      transfer: {
        id: transfer.id,
        status: transfer.status,
        fromAccountId: transfer.fromAccountId,
        toAccountNumber: formatAccountNumber(toAccountNumber),
        amount: { value: transfer.amount.amount.toString(), currency: transfer.amount.currency },
        createdAt: transfer.createdAt.toISOString(),
      },
    };
  }
}
