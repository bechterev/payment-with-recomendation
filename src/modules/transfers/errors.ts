export class AccountNotFoundError extends Error {
  constructor(accountId: string) {
    super(`account not found: ${accountId}`);
  }
}
/** Same text for "no such transfer" and "not yours": do not reveal other people's transfers. */
export class TransferNotFoundError extends Error {
  constructor() {
    super('transfer not found');
  }
}
export class NotRefundableError extends Error {
  constructor() {
    super('this transfer cannot be refunded');
  }
}
export class RefundTooLargeError extends Error {
  constructor() {
    super('the refund is larger than what is left of the payment');
  }
}
export class NotReversibleError extends Error {
  constructor() {
    super('this transfer cannot be reversed');
  }
}
export class CurrencyMismatchError extends Error {}
export class IdempotencyConflictError extends Error {
  constructor() {
    super('Idempotency-Key was already used with a different request');
  }
}
/** Raised by a repository when a concurrent request already stored the same (owner, key). */
export class DuplicateIdempotencyKeyError extends Error {}
/** Raised by a repository when the owner already has a wallet in that currency. */
export class DuplicateWalletError extends Error {}
/** Raised by a repository when another account already has this public number. */
export class DuplicateAccountNumberError extends Error {}
