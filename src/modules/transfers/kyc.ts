import { z } from 'zod';
import type { Clock } from '../../shared/clock.js';
import { isUserId } from '../../shared/auth/jwt.js';
import {
  KycApprovalRequiredError,
  KycLimitError,
  KycNotAnUpgradeError,
  KycRequestDecidedError,
  KycRequestNotFoundError,
  SameOperatorError,
} from './errors.js';
import type {
  KycLevel,
  KycPolicy,
  KycRecord,
  KycRequest,
  KycRequestStatus,
  KycRule,
  Tx,
  UnitOfWork,
} from './ports.js';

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
  readonly newId: () => string;
  /** Missing when KYC is not configured: levels can still be recorded, nothing is limited. */
  readonly policy?: KycPolicy;
}

export interface KycStatus {
  readonly userId: string;
  readonly level: KycLevel;
  readonly limits: KycRule;
}

const rank = (level: KycLevel): number => KYC_LEVELS.indexOf(level);
const LIST_LIMIT = 50;

/**
 * Reads and sets a user's verification level. Lowering a level is immediate (it only takes ability
 * away), raising it is a request that a different operator approves (ADR 0024), the same rule as for
 * reversals. Who may call what is decided by the HTTP layer.
 */
/** The `setBy` of a level that came from the verification provider. */
export const KYC_PROVIDER = 'provider:kyc';

export class KycService {
  constructor(private readonly deps: KycDeps) {}

  async status(userId: string): Promise<KycStatus> {
    const level = await this.deps.uow.run((tx) => tx.kyc.level(userId));
    return { userId, level, limits: this.deps.policy?.[level] ?? {} };
  }

  /** Sets a level that is not higher than the current one. Raising goes through `request`. */
  async set(command: {
    readonly operatorId: string;
    readonly userId: string;
    readonly level: KycLevel;
  }): Promise<KycRecord> {
    if (!isUserId(command.userId)) throw new Error('not a valid user id');
    return this.deps.uow.run(async (tx) => {
      if (rank(command.level) > rank(await tx.kyc.level(command.userId))) {
        throw new KycApprovalRequiredError();
      }
      const record = this.record(command.userId, command.level, command.operatorId);
      await tx.kyc.set(record);
      return record;
    });
  }

  /** An operator asks to raise a user's level. Nothing changes until a different operator approves. */
  async request(command: {
    readonly operatorId: string;
    readonly userId: string;
    readonly level: KycLevel;
  }): Promise<KycRequest> {
    if (!isUserId(command.userId)) throw new Error('not a valid user id');
    return this.deps.uow.run(async (tx) => {
      if (rank(command.level) <= rank(await tx.kyc.level(command.userId))) {
        throw new KycNotAnUpgradeError();
      }
      const request: KycRequest = {
        id: this.deps.newId(),
        userId: command.userId,
        level: command.level,
        requestedBy: command.operatorId,
        status: 'pending',
        createdAt: this.deps.clock.now(),
      };
      await tx.kycRequests.insert(request); // refuses a second pending request for the user
      return request;
    });
  }

  /**
   * A different operator approves. The request is decided first, in one conditional write, and the
   * level is raised in the same transaction: of two operators approving at once only one wins. The
   * level cannot have moved since the request was made: nothing else can raise it while it is pending
   * (one pending request per user, and `set` refuses to raise).
   */
  async approve(command: {
    readonly operatorId: string;
    readonly requestId: string;
  }): Promise<{ request: KycRequest; record: KycRecord }> {
    return this.deps.uow.run(async (tx) => {
      const found = await tx.kycRequests.get(command.requestId);
      if (!found) throw new KycRequestNotFoundError();
      if (found.requestedBy === command.operatorId) throw new SameOperatorError();
      const decision = {
        status: 'approved',
        decidedBy: command.operatorId,
        decidedAt: this.deps.clock.now(),
      } as const;
      if (!(await tx.kycRequests.decide(found.id, decision))) throw new KycRequestDecidedError();
      const record = this.record(found.userId, found.level, command.operatorId);
      await tx.kyc.set(record);
      return { request: { ...found, ...decision }, record };
    });
  }

  /** Any operator may reject, also the one who asked (to withdraw the request). */
  async reject(command: {
    readonly operatorId: string;
    readonly requestId: string;
    readonly note?: string;
  }): Promise<KycRequest> {
    return this.deps.uow.run(async (tx) => {
      const found = await tx.kycRequests.get(command.requestId);
      if (!found) throw new KycRequestNotFoundError();
      const decision = {
        status: 'rejected',
        decidedBy: command.operatorId,
        decidedAt: this.deps.clock.now(),
        ...(command.note === undefined ? {} : { note: command.note }),
      } as const;
      if (!(await tx.kycRequests.decide(found.id, decision))) throw new KycRequestDecidedError();
      return { ...found, ...decision };
    });
  }

  /**
   * The verification provider says where a user stands (ADR 0025). It is the authority for raising and
   * lowering, so no second operator is involved. Events can arrive late, twice or out of order: one
   * that happened before the user's current level was set (by the provider or by an operator) is stale.
   * A request still pending is overtaken by the event and is rejected in the same transaction, so a
   * later approval cannot move the level back.
   */
  async applyProviderEvent(event: {
    readonly userId: string;
    readonly level: KycLevel;
    readonly occurredAt: Date;
  }): Promise<{ status: 'applied' | 'stale' }> {
    if (!isUserId(event.userId)) throw new Error('not a valid user id');
    return this.deps.uow.run(async (tx) => {
      const current = await tx.kyc.get(event.userId);
      if (current !== undefined && current.setAt.getTime() >= event.occurredAt.getTime()) {
        return { status: 'stale' };
      }
      const pending = await tx.kycRequests.pendingForUser(event.userId);
      if (pending !== undefined) {
        await tx.kycRequests.decide(pending.id, {
          status: 'rejected',
          decidedBy: KYC_PROVIDER,
          decidedAt: this.deps.clock.now(),
          note: 'superseded by the verification provider',
        });
      }
      await tx.kyc.set({
        userId: event.userId,
        level: event.level,
        setBy: KYC_PROVIDER,
        setAt: event.occurredAt,
      });
      return { status: 'applied' };
    });
  }

  list(status: KycRequestStatus | undefined): Promise<readonly KycRequest[]> {
    return this.deps.uow.run((tx) => tx.kycRequests.list(status, LIST_LIMIT));
  }

  private record(userId: string, level: KycLevel, setBy: string): KycRecord {
    return { userId, level, setBy, setAt: this.deps.clock.now() };
  }
}
