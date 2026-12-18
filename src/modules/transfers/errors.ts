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
/** A payment above what the sender's verification level allows. The message says which limit, not its size. */
export class KycLimitError extends Error {
  constructor(
    readonly level: string,
    readonly limit: 'per_transfer' | 'daily',
  ) {
    super(
      limit === 'per_transfer'
        ? `this payment is above the limit per payment for verification level "${level}"`
        : `this payment would pass the limit per day for verification level "${level}"`,
    );
  }
}
/** Raising a level needs a request that a second operator approves (ADR 0024); lowering does not. */
export class KycApprovalRequiredError extends Error {
  constructor() {
    super('raising a verification level needs a request approved by a second operator');
  }
}
export class KycNotAnUpgradeError extends Error {
  constructor() {
    super('the requested level is not higher than the current one');
  }
}
export class KycRequestNotFoundError extends Error {
  constructor() {
    super('verification request not found');
  }
}
export class KycRequestDecidedError extends Error {
  constructor() {
    super('this verification request was already decided');
  }
}
export class KycRequestPendingError extends Error {
  constructor() {
    super('this user already has a verification request waiting for a decision');
  }
}
export class RiskCaseNotFoundError extends Error {
  constructor() {
    super('risk case not found');
  }
}
export class RiskCaseDecidedError extends Error {
  constructor() {
    super('this risk case was already decided');
  }
}
export class ReversalRequestNotFoundError extends Error {
  constructor() {
    super('reversal request not found');
  }
}
/** Approving a reversal you asked for yourself defeats the point of a second person. */
export class SameOperatorError extends Error {
  constructor() {
    super('a request must be approved by a different operator than the one who asked for it');
  }
}
export class ReversalRequestDecidedError extends Error {
  constructor() {
    super('this reversal request was already decided');
  }
}
export class ReversalAlreadyRequestedError extends Error {
  constructor() {
    super('a reversal of this transfer is already waiting for approval');
  }
}
/** A chargeback for a top-up that an operator already reversed by hand: nothing is left to take back. */
export class AlreadyReversedError extends Error {
  constructor() {
    super('this transfer was already reversed');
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
