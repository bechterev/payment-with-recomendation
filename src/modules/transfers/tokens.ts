/** Injection token for the persistence adapter (Mongo in production, in-memory in tests). */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');
export const ACCOUNT_REPOSITORY = Symbol('ACCOUNT_REPOSITORY');
export const PROFILE_REPOSITORY = Symbol('PROFILE_REPOSITORY');
export const PSP_WEBHOOK_SECRET = Symbol('PSP_WEBHOOK_SECRET');
export const CLOCK = Symbol('CLOCK');
export const TRANSFER_HISTORY = Symbol('TRANSFER_HISTORY');
/** The shared MongoClient provided by MongoPersistenceModule (other modules store their data in the same database). */
export const MONGO_CLIENT = Symbol('MONGO_CLIENT');
