import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { MoneyError } from '../../../shared/money.js';
import { InsufficientFundsError, LedgerError } from '../../ledger/index.js';
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  IdempotencyConflictError,
} from '../errors.js';

const classify = (error: Error): { status: number; code: string } => {
  if (error instanceof AccountNotFoundError) return { status: 404, code: 'account_not_found' };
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
  LedgerError,
  MoneyError,
)
export class DomainExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, code } = classify(exception);
    response.status(status).json({ statusCode: status, code, message: exception.message });
  }
}
