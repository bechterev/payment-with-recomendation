/** Injection token for the persistence adapter (Mongo in production, in-memory in tests). */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');
export const ACCOUNT_REPOSITORY = Symbol('ACCOUNT_REPOSITORY');
export const PROFILE_REPOSITORY = Symbol('PROFILE_REPOSITORY');
export const PSP_WEBHOOK_SECRET = Symbol('PSP_WEBHOOK_SECRET');
export const CLOCK = Symbol('CLOCK');
/** How long funds from a provider top-up cannot be spent, in milliseconds (0 = no hold). */
export const FUNDS_HOLD_MS = Symbol('FUNDS_HOLD_MS');
/** How much of the funds on hold may be spent anyway, in minor units (0 = none), ADR 0019. */
export const FUNDS_HOLD_ALLOWANCE = Symbol('FUNDS_HOLD_ALLOWANCE');
/** Limits per KYC level on what a user sends; absent when KYC limits are not configured (ADR 0023). */
export const KYC_POLICY = Symbol('KYC_POLICY');
export const KYC_WEBHOOK_SECRET = Symbol('KYC_WEBHOOK_SECRET');
/** Stored risk assessments (ADR 0027). Provided by the persistence module. */
export const RISK_ASSESSMENT_STORE = Symbol('RISK_ASSESSMENT_STORE');
/** Called with each committed payment; present only while risk assessment runs (RISK_MODE=shadow). */
/** The review queue of flagged payments (ADR 0028). Provided by the persistence module. */
export const RISK_CASE_STORE = Symbol('RISK_CASE_STORE');
export const RISK_OBSERVER = Symbol('RISK_OBSERVER');
export const TRANSFER_HISTORY = Symbol('TRANSFER_HISTORY');
/** The shared MongoClient provided by MongoPersistenceModule (other modules store their data in the same database). */
export const MONGO_CLIENT = Symbol('MONGO_CLIENT');
