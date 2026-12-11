import { z } from 'zod';
import { money } from '../../../shared/money.js';

/** Amounts travel as strings of minor units: JSON numbers cannot carry int64 safely. */
const amountSchema = z.strictObject({
  value: z.string().regex(/^[1-9]\d{0,17}$/, 'must be a positive integer in minor units'),
  currency: z.enum(['EUR', 'USD']),
});

export const createTransferSchema = z
  .strictObject({
    fromAccountId: z.string().min(1).max(64),
    toAccountId: z.string().min(1).max(64),
    amount: amountSchema,
  })
  .transform((body) => ({
    fromAccountId: body.fromAccountId,
    toAccountId: body.toAccountId,
    amount: money(BigInt(body.amount.value), body.amount.currency),
  }));
export type CreateTransferBody = z.output<typeof createTransferSchema>;

export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

export const openWalletSchema = z.strictObject({ currency: z.enum(['EUR', 'USD']) });
export const accountIdSchema = z.string().min(1).max(64);

/** The only provider event we act on. Unknown fields or types are rejected, not silently ignored. */
export const pspEventSchema = z
  .strictObject({
    id: idempotencyKeySchema,
    type: z.literal('payment.succeeded'),
    walletId: accountIdSchema,
    amount: amountSchema,
  })
  .transform((event) => ({
    id: event.id,
    walletId: event.walletId,
    amount: money(BigInt(event.amount.value), event.amount.currency),
  }));
