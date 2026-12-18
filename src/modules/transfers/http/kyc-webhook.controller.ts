import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { isUserId } from '../../../shared/auth/jwt.js';
import type { Clock } from '../../../shared/clock.js';
import { KycService } from '../kyc.js';
import { verifySignature } from '../psp-signature.js';
import { CLOCK, KYC_WEBHOOK_SECRET } from '../tokens.js';
import { kycProviderEventSchema } from './schemas.js';

const TOLERANCE_SECONDS = 300;
/** An event from the future would pin the level and make every later real event look stale. */
const FUTURE_SKEW_MS = 60_000;

@Controller('webhooks')
export class KycWebhookController {
  constructor(
    @Inject(KycService) private readonly kyc: KycService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Optional() @Inject(KYC_WEBHOOK_SECRET) private readonly secret?: string,
  ) {}

  /** Same signature scheme as the payment webhook, with its own secret. Off when no secret is set. */
  @Post('kyc')
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-kyc-signature') signature: string | undefined,
  ): Promise<{ status: 'applied' | 'stale' }> {
    if (this.secret === undefined) throw new NotFoundException();
    const rawBody = request.rawBody;
    const now = this.clock.now();
    const authentic =
      rawBody !== undefined &&
      verifySignature({
        secret: this.secret,
        header: signature,
        rawBody,
        nowSeconds: Math.floor(now.getTime() / 1000),
        toleranceSeconds: TOLERANCE_SECONDS,
      });
    if (!authentic) throw new UnauthorizedException();

    const event = kycProviderEventSchema.safeParse(request.body);
    if (!event.success || !isUserId(event.data.userId))
      throw new BadRequestException('invalid event');
    if (event.data.occurredAt.getTime() > now.getTime() + FUTURE_SKEW_MS) {
      throw new BadRequestException('invalid event');
    }
    return this.kyc.applyProviderEvent(event.data);
  }
}
