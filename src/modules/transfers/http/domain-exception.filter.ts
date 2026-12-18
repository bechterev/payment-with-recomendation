import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { MoneyError } from '../../../shared/money.js';
import { reportErrorCode } from '../../../shared/observability/request-observer.js';
import { InsufficientFundsError, LedgerError } from '../../ledger/index.js';
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  IdempotencyConflictError,
  KycApprovalRequiredError,
  KycLimitError,
  KycNotAnUpgradeError,
  KycRequestDecidedError,
  KycRequestNotFoundError,
  KycRequestPendingError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  ReversalAlreadyRequestedError,
  ReversalRequestDecidedError,
  ReversalRequestNotFoundError,
  RiskCaseDecidedError,
  RiskCaseNotFoundError,
  SameOperatorError,
  TransferNotFoundError,
} from '../errors.js';

const classify = (error: Error): { status: number; code: string } => {
  if (error instanceof AccountNotFoundError) return { status: 404, code: 'account_not_found' };
  if (error instanceof TransferNotFoundError) return { status: 404, code: 'transfer_not_found' };
  if (error instanceof ReversalRequestNotFoundError)
    return { status: 404, code: 'reversal_request_not_found' };
  if (error instanceof RiskCaseNotFoundError) return { status: 404, code: 'risk_case_not_found' };
  if (error instanceof RiskCaseDecidedError) return { status: 409, code: 'risk_case_decided' };
  if (error instanceof SameOperatorError) return { status: 403, code: 'same_operator' };
  if (error instanceof ReversalRequestDecidedError)
    return { status: 409, code: 'reversal_request_decided' };
  if (error instanceof ReversalAlreadyRequestedError)
    return { status: 409, code: 'reversal_already_requested' };
  if (error instanceof KycApprovalRequiredError)
    return { status: 422, code: 'kyc_approval_required' };
  if (error instanceof KycNotAnUpgradeError) return { status: 422, code: 'kyc_not_an_upgrade' };
  if (error instanceof KycRequestNotFoundError)
    return { status: 404, code: 'kyc_request_not_found' };
  if (error instanceof KycRequestDecidedError) return { status: 409, code: 'kyc_request_decided' };
  if (error instanceof KycRequestPendingError) return { status: 409, code: 'kyc_request_pending' };
  if (error instanceof KycLimitError) return { status: 422, code: 'kyc_limit_exceeded' };
  if (error instanceof NotRefundableError) return { status: 422, code: 'not_refundable' };
  if (error instanceof RefundTooLargeError) return { status: 422, code: 'refund_too_large' };
  if (error instanceof NotReversibleError) return { status: 422, code: 'not_reversible' };
  if (error instanceof IdempotencyConflictError)
    return { status: 409, code: 'idempotency_conflict' };
  if (error instanceof InsufficientFundsError) return { status: 422, code: 'insufficient_funds' };
  if (error instanceof CurrencyMismatchError) return { status: 422, code: 'currency_mismatch' };
  if (error instanceof MoneyError) return { status: 422, code: 'invalid_amount' };
  return { status: 422, code: 'invalid_transfer' };
};

/** Maps expected domain errors to stable HTTP codes. Anything else stays a plain 500. */
@Catch(
  AccountNotFoundError,
  CurrencyMismatchError,
  IdempotencyConflictError,
  KycApprovalRequiredError,
  KycLimitError,
  KycNotAnUpgradeError,
  KycRequestDecidedError,
  KycRequestNotFoundError,
  KycRequestPendingError,
  NotRefundableError,
  NotReversibleError,
  RefundTooLargeError,
  ReversalAlreadyRequestedError,
  ReversalRequestDecidedError,
  ReversalRequestNotFoundError,
  RiskCaseDecidedError,
  RiskCaseNotFoundError,
  SameOperatorError,
  TransferNotFoundError,
  LedgerError,
  MoneyError,
)
export class DomainExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, code } = classify(exception);
    reportErrorCode(response, code);
    response.status(status).json({ statusCode: status, code, message: exception.message });
  }
}
