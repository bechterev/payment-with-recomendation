import { z } from 'zod';
import type { Clock } from '../../shared/clock.js';
import { isUserId } from '../../shared/auth/jwt.js';
import { KycLimitError } from './errors.js';
import type { KycLevel, KycPolicy, KycRecord, KycRule, Tx, UnitOfWork } from './ports.js';

export { KycLimitError };

export const KYC_LEVELS: readonly KycLevel[] = ['none', 'basic', 'full'];
export const isKycLevel = (value: unknown): value is KycLevel =>
  KYC_LEVELS.some((l) => l === value);

const amount = z.string().regex(/^\d{1,18}$/, { error: 'must be 1-18 digits (minor units)' });
const ruleSchema = z.strictObject({ perTransfer: amount.optional(), dailySend: amount.optional() });
const policySchema = z.strictObject({ none: ruleSchema, basic: ruleSchema, full: ruleSchema });

const LIMITS = [
  ['perTransfer', 'perTransferMinor'],
  ['dailySend', 'dailySendMinor'],
] as const;

/**
 * `KYC_LIMITS`: `{"none":{...},"basic":{...},"full":{...}}`, each with optional `perTransfer` and
 * `dailySend` in minor units. Every level must be named (a forgotten one must not mean "unlimited")
 * and a higher level may never allow less than a lower one.
 */
export const parseKycPolicy = (text: string): { policy: KycPolicy } | { error: string } => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: 'KYC_LIMITS: not valid JSON' };
  }
  const parsed = policySchema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ');
    return { error: `KYC_LIMITS: ${where}` };
  }
  const rule = (r: z.output<typeof ruleSchema>): KycRule => ({
    ...(r.perTransfer === undefined ? {} : { perTransferMinor: BigInt(r.perTransfer) }),
    ...(r.dailySend === undefined ? {} : { dailySendMinor: BigInt(r.dailySend) }),
  });
  const policy: KycPolicy = {
    none: rule(parsed.data.none),
    basic: rule(parsed.data.basic),
    full: rule(parsed.data.full),
  };
  for (const [name, key] of LIMITS) {
    const none = policy.none[key];
    const basic = policy.basic[key];
    const full = policy.full[key];
    // A missing limit is no limit, the largest of all.
    const allows = (low: bigint | undefined, high: bigint | undefined): boolean =>
      high === undefined || (low !== undefined && low <= high);
    if (!allows(none, basic) || !allows(basic, full)) {
      return { error: `KYC_LIMITS: ${name}: more verification must never allow less` };
    }
  }
  return { policy };
};

const DAY_MS = 86_400_000;
/** The counting day is the UTC day, so every instance agrees without a shared clock setting. */
const dayOf = (now: Date): number => Math.floor(now.getTime() / DAY_MS);

/**
 * Checks a payment against the limits of its sender's level (ADR 0023). Runs inside the payment's
 * own transaction: the day's total is raised in the same atomic step that checks it, and a payment
 * that fails afterwards (for example for lack of money) rolls the count back with everything else.
 */
export const enforceKyc = async (
  tx: Tx,
  policy: KycPolicy,
  now: Date,
  payer: { readonly userId: string; readonly currency: 'EUR' | 'USD'; readonly amount: bigint },
): Promise<void> => {
  const level = await tx.kyc.level(payer.userId);
  const rule = policy[level];
  if (rule.perTransferMinor !== undefined && payer.amount > rule.perTransferMinor) {
    throw new KycLimitError(level, 'per_transfer');
  }
  const daily = rule.dailySendMinor;
  if (daily === undefined) return;
  if (!(await tx.kyc.spend(payer.userId, payer.currency, dayOf(now), payer.amount, daily))) {
    throw new KycLimitError(level, 'daily');
  }
};

export interface KycDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  /** Missing when KYC is not configured: levels can still be recorded, nothing is limited. */
  readonly policy?: KycPolicy;
}

export interface KycStatus {
  readonly userId: string;
  readonly level: KycLevel;
  readonly limits: KycRule;
}

/** Reads and sets a user's verification level. Who may call it is decided by the HTTP layer. */
export class KycService {
  constructor(private readonly deps: KycDeps) {}

  async status(userId: string): Promise<KycStatus> {
    const level = await this.deps.uow.run((tx) => tx.kyc.level(userId));
    return { userId, level, limits: this.deps.policy?.[level] ?? {} };
  }

  async set(command: {
    readonly operatorId: string;
    readonly userId: string;
    readonly level: KycLevel;
  }): Promise<KycRecord> {
    if (!isUserId(command.userId)) throw new Error('not a valid user id');
    const record: KycRecord = {
      userId: command.userId,
      level: command.level,
      setBy: command.operatorId,
      setAt: this.deps.clock.now(),
    };
    await this.deps.uow.run((tx) => tx.kyc.set(record));
    return record;
  }
}
