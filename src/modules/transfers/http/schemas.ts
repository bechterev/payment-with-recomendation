import { z } from 'zod';
import { money } from '../../../shared/money.js';
import { parseAccountNumber } from '../account-number.js';
import { parseDisplayName } from '../profile.js';
import { RULES_VERSIONS } from '../risk/rules.js';
import { decodeCursor } from './history-cursor.js';

/** Amounts travel as strings of minor units: JSON numbers cannot carry int64 safely. */
const amountSchema = z.strictObject({
  value: z.string().regex(/^[1-9]\d{0,17}$/, 'must be a positive integer in minor units'),
  currency: z.enum(['EUR', 'USD']),
});

export const createTransferSchema = z
  .strictObject({
    fromAccountId: z.string().min(1).max(64),
    /** The recipient's public number as a person writes it; internal ids are not accepted. */
    toAccountNumber: z.string().max(40),
    amount: amountSchema,
  })
  .transform((body, ctx) => {
    const toAccountNumber = parseAccountNumber(body.toAccountNumber);
    if (toAccountNumber === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountNumber'],
        message: 'not a valid account number',
      });
      return z.NEVER;
    }
    return {
      fromAccountId: body.fromAccountId,
      toAccountNumber,
      amount: money(BigInt(body.amount.value), body.amount.currency),
    };
  });
export type CreateTransferBody = z.output<typeof createTransferSchema>;

/** Refund: no amount means "everything that is left". */
export const refundSchema = z
  .strictObject({ amount: amountSchema.optional() })
  .transform((body) => ({
    ...(body.amount === undefined
      ? {}
      : { amount: money(BigInt(body.amount.value), body.amount.currency) }),
  }));
export type RefundBody = z.output<typeof refundSchema>;

export const profileSchema = z
  .strictObject({ displayName: z.string().max(200) })
  .transform((body, ctx) => {
    const displayName = parseDisplayName(body.displayName);
    if (displayName === undefined) {
      ctx.addIssue({ code: 'custom', path: ['displayName'], message: 'not a valid name' });
      return z.NEVER;
    }
    return { displayName };
  });
export type ProfileBody = z.output<typeof profileSchema>;

export const lookupQuerySchema = z
  .strictObject({ number: z.string().max(40) })
  .transform((query, ctx) => {
    const number = parseAccountNumber(query.number);
    if (number === undefined) {
      ctx.addIssue({ code: 'custom', path: ['number'], message: 'not a valid account number' });
      return z.NEVER;
    }
    return { number };
  });
export type LookupQuery = z.output<typeof lookupQuerySchema>;

export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

export const openWalletSchema = z.strictObject({ currency: z.enum(['EUR', 'USD']) });
export const accountIdSchema = z.string().min(1).max(64);

/** An operator sets how far a user was verified (ADR 0023). */
export const kycLevelSchema = z.strictObject({ level: z.enum(['none', 'basic', 'full']) });
export type KycLevelBody = z.output<typeof kycLevelSchema>;
/** A request to raise a user's level; the level asked for is above `none` by definition. */
export const kycRequestSchema = z.strictObject({
  userId: z.string().min(1).max(64),
  level: z.enum(['basic', 'full']),
});
export type KycRequestBody = z.output<typeof kycRequestSchema>;

/** What the verification provider tells us (ADR 0025). `occurredAt` orders events that arrive late. */
export const kycProviderEventSchema = z
  .strictObject({
    id: idempotencyKeySchema,
    userId: z.string().min(1).max(64),
    level: z.enum(['none', 'basic', 'full']),
    occurredAt: z.iso.datetime(),
  })
  .transform((event) => ({
    userId: event.userId,
    level: event.level,
    occurredAt: new Date(event.occurredAt),
  }));

/** Which risk assessments an operator wants to see (ADR 0027). */
export const riskQuerySchema = z.strictObject({
  transferId: accountIdSchema.optional(),
  userId: z.string().min(1).max(64).optional(),
  bucket: z.enum(['low', 'medium', 'high']).optional(),
  rulesVersion: z.enum(RULES_VERSIONS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type RiskQuery = z.output<typeof riskQuerySchema>;

/** Which review cases to list (ADR 0028). Without a status: the ones still open. */
export const riskCaseListSchema = z.strictObject({
  status: z.enum(['open', 'confirmed', 'dismissed']).default('open'),
});
export type RiskCaseListQuery = z.output<typeof riskCaseListSchema>;

/** An operator's decision on a flagged payment; the reason is mandatory. */
export const riskCaseDecisionSchema = z.strictObject({
  decision: z.enum(['confirmed', 'dismissed']),
  note: z.string().trim().min(1).max(200),
});
export type RiskCaseDecisionBody = z.output<typeof riskCaseDecisionSchema>;

/** An operator asks for a payment to be undone; a different operator decides (ADR 0018). */
export const reversalRequestSchema = z.strictObject({
  transferId: accountIdSchema,
  reason: z.string().trim().min(1).max(200),
});
export type ReversalRequestBody = z.output<typeof reversalRequestSchema>;

export const rejectionSchema = z.strictObject({
  note: z.string().trim().min(1).max(200).optional(),
});
export type RejectionBody = z.output<typeof rejectionSchema>;

export const reversalListQuerySchema = z.strictObject({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
});
export type ReversalListQuery = z.output<typeof reversalListQuerySchema>;

/**
 * The provider events we act on: a successful payment (credit the wallet) and a chargeback (take it
 * back). Unknown types and fields are rejected, not silently ignored.
 */
/**
 * Chargebacks are stored under `chargeback:<event id>` next to payment events (same owner, same table):
 * a payment event id with that prefix could be mistaken for a chargeback's key, so it is refused.
 */
const providerEventId = idempotencyKeySchema.refine((id) => !id.startsWith('chargeback:'), {
  error: 'event id must not start with "chargeback:"',
});

export const pspEventSchema = z
  .discriminatedUnion('type', [
    z.strictObject({
      id: providerEventId,
      type: z.literal('payment.succeeded'),
      walletId: accountIdSchema,
      amount: amountSchema,
    }),
    z.strictObject({
      id: providerEventId,
      type: z.literal('payment.charged_back'),
      /** The id of the `payment.succeeded` event that credited the wallet. */
      paymentId: idempotencyKeySchema,
      amount: amountSchema,
    }),
  ])
  .transform((event) =>
    event.type === 'payment.succeeded'
      ? ({
          kind: 'payment',
          id: event.id,
          walletId: event.walletId,
          amount: money(BigInt(event.amount.value), event.amount.currency),
        } as const)
      : ({
          kind: 'chargeback',
          id: event.id,
          paymentEventId: event.paymentId,
          amount: money(BigInt(event.amount.value), event.amount.currency),
        } as const),
  );

export const historyQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const cursor = decodeCursor(value);
      if (!cursor) {
        ctx.addIssue({ code: 'custom', message: 'invalid cursor' });
        return z.NEVER;
      }
      return cursor;
    }),
});
export type HistoryQuery = z.output<typeof historyQuerySchema>;
