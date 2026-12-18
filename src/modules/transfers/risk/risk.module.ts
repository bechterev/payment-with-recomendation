import { Logger, Module, type DynamicModule } from '@nestjs/common';
import { systemClock } from '../../../shared/clock.js';
import { MetricsRegistry } from '../../../shared/observability/registry.js';
import type {
  AccountRepository,
  KycPolicy,
  TransferHistoryRepository,
  TransferRecord,
  UnitOfWork,
} from '../ports.js';
import {
  ACCOUNT_REPOSITORY,
  KYC_POLICY,
  RISK_ASSESSMENT_STORE,
  RISK_OBSERVER,
  TRANSFER_HISTORY,
  UNIT_OF_WORK,
} from '../tokens.js';
import { RiskMonitor, type RiskOutcome } from './monitor.js';
import type { RiskParams } from './params.js';
import type { RulesVersion } from './rules.js';
import type { RiskAssessmentStore } from './types.js';

/**
 * Switches risk assessment on in the shadow (ADR 0027): every committed payment is looked at and the
 * assessment is stored. Not imported at all when RISK_MODE is off, and then nothing here runs.
 */
@Module({})
export class RiskModule {
  static forRoot(params: RiskParams, versions?: readonly RulesVersion[]): DynamicModule {
    return {
      module: RiskModule,
      global: true,
      providers: [
        {
          provide: RISK_OBSERVER,
          inject: [
            ACCOUNT_REPOSITORY,
            TRANSFER_HISTORY,
            UNIT_OF_WORK,
            RISK_ASSESSMENT_STORE,
            { token: KYC_POLICY, optional: true },
            { token: MetricsRegistry, optional: true },
          ],
          useFactory: (
            accounts: AccountRepository,
            history: TransferHistoryRepository,
            uow: UnitOfWork,
            store: RiskAssessmentStore,
            kycPolicy: KycPolicy | undefined,
            registry: MetricsRegistry | undefined,
          ): ((transfer: TransferRecord) => Promise<void>) => {
            const log = new Logger('Risk');
            const counter = registry?.counter(
              'risk_assessments_total',
              'Payments looked at by the risk rules, by outcome (low, medium, high, skipped, failed).',
              ['outcome'],
            );
            const monitor = new RiskMonitor({
              accounts,
              history,
              uow,
              store,
              clock: systemClock,
              params,
              ...(versions === undefined ? {} : { versions }),
              ...(kycPolicy === undefined ? {} : { kycPolicy }),
              report: (outcome: RiskOutcome, error?: unknown) => {
                counter?.inc({ outcome });
                if (error !== undefined) {
                  log.warn(
                    `risk assessment failed: ${error instanceof Error ? error.message : 'unknown error'}`,
                  );
                }
              },
            });
            return (transfer) => monitor.observe(transfer);
          },
        },
      ],
      exports: [RISK_OBSERVER],
    };
  }
}
