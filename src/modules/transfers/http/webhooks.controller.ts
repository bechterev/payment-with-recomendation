import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Clock } from '../../../shared/clock.js';
import { MetricsRegistry, type Counter } from '../../../shared/observability/registry.js';
import { ChargebackService } from '../adjustments.js';
import { AlreadyReversedError } from '../errors.js';
import { verifySignature } from '../psp-signature.js';
import type { AccountRepository } from '../ports.js';
import { ACCOUNT_REPOSITORY, CLOCK, PSP_WEBHOOK_SECRET } from '../tokens.js';
import { TopUpService } from '../topup-service.js';
import { pspEventSchema } from './schemas.js';

/** Providers re-deliver until they get a 2xx; five minutes also bounds replay of captured requests. */
const TOLERANCE_SECONDS = 300;

@Controller('webhooks')
export class WebhooksController {
  constructor(
    @Inject(TopUpService) private readonly topUp: TopUpService,
    @Inject(ChargebackService) private readonly chargebacks: ChargebackService,
    @Inject(PSP_WEBHOOK_SECRET) private readonly secret: string,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Optional() @Inject(MetricsRegistry) registry?: MetricsRegistry,
  ) {
    this.chargebackCounter = registry?.counter(
      'chargebacks_total',
      'Provider chargebacks processed, by outcome.',
      ['outcome'],
    );
    this.overdrawnCounter = registry?.counter(
      'wallets_overdrawn_total',
      'Chargebacks that left a wallet below zero: money the platform has to recover.',
      [],
    );
  }

  private readonly chargebackCounter: Counter | undefined;
  private readonly overdrawnCounter: Counter | undefined;

  /** No user auth here: the caller is the provider, proven by the HMAC signature over the raw body. */
  @Post('psp')
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-psp-signature') signature: string | undefined,
  ): Promise<{ status: 'credited' | 'charged_back' | 'already_reversed' | 'duplicate' }> {
    const rawBody = request.rawBody;
    const authentic =
      rawBody !== undefined &&
      verifySignature({
        secret: this.secret,
        header: signature,
        rawBody,
        nowSeconds: Math.floor(this.clock.now().getTime() / 1000),
        toleranceSeconds: TOLERANCE_SECONDS,
      });
    // Nothing is parsed or looked up before the signature is proven.
    if (!authentic) throw new UnauthorizedException();

    const event = pspEventSchema.safeParse(request.body);
    if (!event.success) throw new BadRequestException('invalid event');

    if (event.data.kind === 'chargeback') {
      try {
        const { transfer, replayed } = await this.chargebacks.execute({
          eventId: event.data.id,
          paymentEventId: event.data.paymentEventId,
          amount: event.data.amount,
        });
        this.chargebackCounter?.inc({ outcome: replayed ? 'duplicate' : 'applied' });
        if (!replayed) await this.countIfOverdrawn(transfer.fromAccountId);
        return { status: replayed ? 'duplicate' : 'charged_back' };
      } catch (error) {
        // Acknowledged (2xx), or the provider would retry for days a dispute that needs no action.
        if (error instanceof AlreadyReversedError) {
          this.chargebackCounter?.inc({ outcome: 'already_reversed' });
          return { status: 'already_reversed' };
        }
        throw error;
      }
    }
    const { replayed } = await this.topUp.credit(event.data);
    return { status: replayed ? 'duplicate' : 'credited' };
  }

  /** The wallet the chargeback was taken from: below zero means the user had already spent the money. */
  private async countIfOverdrawn(walletId: string): Promise<void> {
    const wallet = await this.accounts.findById(walletId);
    if (wallet !== undefined && wallet.balance < 0n) this.overdrawnCounter?.inc();
  }
}
