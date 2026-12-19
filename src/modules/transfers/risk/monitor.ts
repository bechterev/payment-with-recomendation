import type { Clock } from '../../../shared/clock.js';
import type {
  AccountRepository,
  HistoryCursor,
  KycPolicy,
  TransferHistoryRepository,
  TransferRecord,
  UnitOfWork,
} from '../ports.js';
import { pspAccountId } from '../topup-service.js';
import { computeFeatures } from './features.js';
import { paramsHash, type RiskParams } from './params.js';
import { evaluate, PRIMARY_RULES_VERSION, snapshotOf, type RulesVersion } from './rules.js';
import type { RiskAssessment, RiskAssessmentStore, RiskBucket, RiskCaseStore } from './types.js';

/** How far back the history reads go, in transfers: enough for a day of busy use. */
const PAYER_HISTORY = 200;
/** The recipient's last day is read in pages of this many transfers, at most this many pages. */
const RECIPIENT_PAGE = 100;
const RECIPIENT_MAX_PAGES = 5;
const DAY_MS = 24 * 3_600_000;

export type RiskOutcome = RiskBucket | 'skipped' | 'failed';

export interface RiskMonitorDeps {
  readonly accounts: Pick<AccountRepository, 'findById'>;
  readonly history: TransferHistoryRepository;
  readonly uow: UnitOfWork;
  readonly store: RiskAssessmentStore;
  readonly clock: Clock;
  readonly params: RiskParams;
  /** Queues flagged payments for a person to look at (ADR 0028); without it no case is opened. */
  readonly review?: { readonly cases: RiskCaseStore; readonly from: 'medium' | 'high' };
  /** For tests: the size of a page and the number of pages read of the recipient's history. */
  readonly recipientPaging?: { readonly page: number; readonly maxPages: number };
  /** Called when a payment was queued for review. */
  readonly caseOpened?: () => void;
  /** Rule sets to run side by side on every payment; the first is reported. Default: the latest. */
  readonly versions?: readonly RulesVersion[];
  /** Only used to know the sender's per-payment limit. */
  readonly kycPolicy?: KycPolicy;
  /** Metrics and logging; given the error when one happened. */
  readonly report?: (outcome: RiskOutcome, error?: unknown) => void;
}

/**
 * Looks at a payment after it was committed and stores how suspicious it was (ADR 0027). Shadow only:
 * it reads and writes its own collection and never touches money or the payment's answer.
 */
export class RiskMonitor {
  constructor(private readonly deps: RiskMonitorDeps) {}

  /** Never throws: whatever goes wrong here must not reach a payment that already happened. */
  async observe(transfer: TransferRecord): Promise<void> {
    try {
      const assessment = await this.assess(transfer);
      this.deps.report?.(assessment === undefined ? 'skipped' : assessment.bucket);
    } catch (error) {
      this.deps.report?.('failed', error);
    }
  }

  /**
   * The assessments of a user's payment, stored, one per rule set; undefined for transfers that are
   * not one (top-ups, refunds). The first is the one that is reported.
   */
  async assess(transfer: TransferRecord): Promise<RiskAssessment | undefined> {
    if ((transfer.kind ?? 'payment') !== 'payment') return undefined;
    const wallet = await this.deps.accounts.findById(transfer.fromAccountId);
    if (wallet?.kind !== 'wallet') return undefined;

    const [payee, payerHistory, recipient, kycLevel] = await Promise.all([
      this.deps.accounts.findById(transfer.toAccountId),
      this.deps.history.listForAccount(wallet.id, { limit: PAYER_HISTORY }),
      this.recipientDay(transfer.toAccountId, transfer.createdAt),
      this.deps.uow.run((tx) => tx.kyc.level(wallet.ownerId)),
    ]);
    // The payment went through, so the recipient exists: anything else is a fault, not a skip.
    if (payee === undefined) throw new Error(`recipient ${transfer.toAccountId} not found`);
    const features = computeFeatures({
      transfer,
      walletCreatedAt: wallet.createdAt,
      payeeWalletCreatedAt: payee.createdAt,
      payerHistory,
      recipientHistory: recipient.records,
      recipientHistoryComplete: recipient.complete,
      pspAccountId: pspAccountId(transfer.amount.currency),
      kycLevel,
      perTransferLimitMinor: this.deps.kycPolicy?.[kycLevel].perTransferMinor,
    });
    const snapshot = snapshotOf(features);
    const hash = paramsHash(this.deps.params);
    const assessments = (this.deps.versions ?? [PRIMARY_RULES_VERSION]).map(
      (rulesVersion): RiskAssessment => ({
        transferId: transfer.id,
        userId: wallet.ownerId,
        currency: transfer.amount.currency,
        ...evaluate(features, this.deps.params, rulesVersion),
        features: snapshot,
        rulesVersion,
        paramsHash: hash,
        computedAt: this.deps.clock.now(),
      }),
    );
    for (const assessment of assessments) await this.deps.store.save(assessment);
    const reported = assessments[0];
    if (reported !== undefined) await this.queue(reported);
    return reported;
  }

  /**
   * The recipient's transfers back to 24 hours before the payment, newest first, read page by page: a
   * fixed number of records would cut a busy account's day short (and let later payments, handled late,
   * push the window out). `complete` is false when the pages ran out first.
   */
  private async recipientDay(
    accountId: string,
    at: Date,
  ): Promise<{ records: TransferRecord[]; complete: boolean }> {
    const { page, maxPages } = this.deps.recipientPaging ?? {
      page: RECIPIENT_PAGE,
      maxPages: RECIPIENT_MAX_PAGES,
    };
    const since = at.getTime() - DAY_MS;
    const records: TransferRecord[] = [];
    let before: HistoryCursor | undefined;
    for (let read = 0; read < maxPages; read += 1) {
      const batch = await this.deps.history.listForAccount(accountId, { limit: page, before });
      records.push(...batch);
      const oldest = batch.at(-1);
      if (oldest === undefined || batch.length < page || oldest.createdAt.getTime() < since) {
        return { records, complete: true };
      }
      before = { createdAt: oldest.createdAt, id: oldest.id };
    }
    return { records, complete: false };
  }

  /** Opens a case when the reported assessment is strong enough. Opening twice changes nothing. */
  private async queue(assessment: RiskAssessment): Promise<void> {
    const { review } = this.deps;
    if (review === undefined) return;
    const rank: Record<RiskBucket, number> = { low: 0, medium: 1, high: 2 };
    if (rank[assessment.bucket] < rank[review.from]) return;
    const opened = await review.cases.open({
      id: assessment.transferId,
      userId: assessment.userId,
      score: assessment.score,
      bucket: assessment.bucket,
      rulesVersion: assessment.rulesVersion,
      status: 'open',
      openedAt: assessment.computedAt,
    });
    if (opened) this.deps.caseOpened?.();
  }
}
