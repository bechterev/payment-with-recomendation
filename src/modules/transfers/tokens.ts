/** Injection token for the persistence adapter (Mongo in production, in-memory in tests). */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');
export const ACCOUNT_REPOSITORY = Symbol('ACCOUNT_REPOSITORY');
