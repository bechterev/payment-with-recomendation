import type { Clock } from '../../../shared/clock.js';
import type {
  AccountRepository,
  KycPolicy,
  TransferHistoryRepository,
  TransferRecord,
  UnitOfWork,
} from '../ports.js';
import { pspAccountId } from '../topup-service.js';
import { computeFeatures } from './features.js';
import { paramsHash, type RiskParams } from './params.js';
import { evaluate, RULES_VERSION, snapshotOf } from './rules.js';
import type { RiskAssessment, RiskAssessmentStore, RiskBucket } from './types.js';

/** How far back the history reads go, in transfers: enough for a day of busy use. */
const PAYER_HISTORY = 200;
const RECIPIENT_HISTORY = 100;

export type RiskOutcome = RiskBucket | 'skipped' | 'failed';

export interface RiskMonitorDeps {
  readonly accounts: Pick<AccountRepository, 'findById'>;
  readonly history: TransferHistoryRepository;
  readonly uow: UnitOfWork;
  readonly store: RiskAssessmentStore;
  readonly clock: Clock;
  readonly params: RiskParams;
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

  /** The assessment of a user's payment, stored; undefined for transfers that are not one (top-ups, refunds). */
  async assess(transfer: TransferRecord): Promise<RiskAssessment | undefined> {
    if ((transfer.kind ?? 'payment') !== 'payment') return undefined;
    const wallet = await this.deps.accounts.findById(transfer.fromAccountId);
    if (wallet?.kind !== 'wallet') return undefined;

    const [payerHistory, recipientHistory, kycLevel] = await Promise.all([
      this.deps.history.listForAccount(wallet.id, { limit: PAYER_HISTORY }),
      this.deps.history.listForAccount(transfer.toAccountId, { limit: RECIPIENT_HISTORY }),
      this.deps.uow.run((tx) => tx.kyc.level(wallet.ownerId)),
    ]);
    const features = computeFeatures({
      transfer,
      walletCreatedAt: wallet.createdAt,
      payerHistory,
      recipientHistory,
      pspAccountId: pspAccountId(transfer.amount.currency),
      kycLevel,
      perTransferLimitMinor: this.deps.kycPolicy?.[kycLevel].perTransferMinor,
    });
    const { score, bucket, reasons } = evaluate(features, this.deps.params);
    const assessment: RiskAssessment = {
      transferId: transfer.id,
      userId: wallet.ownerId,
      currency: transfer.amount.currency,
      score,
      bucket,
      reasons,
      features: snapshotOf(features),
      rulesVersion: RULES_VERSION,
      paramsHash: paramsHash(this.deps.params),
      computedAt: this.deps.clock.now(),
    };
    await this.deps.store.save(assessment);
    return assessment;
  }
}
