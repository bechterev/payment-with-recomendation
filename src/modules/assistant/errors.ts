/** The draft does not exist or belongs to someone else (deliberately indistinguishable). */
export class DraftNotFoundError extends Error {
  constructor() {
    super('draft not found');
  }
}
export class DraftExpiredError extends Error {
  constructor() {
    super('draft expired');
  }
}
/** The requested transfer makes no sense (for example, to the same account). */
export class InvalidDraftError extends Error {}
