# ADR 0020: Key rotation and token revocation

Status: accepted. Extends ADR 0011.

## Problem

ADR 0011 left two gaps: the signing secret could not be changed without logging everybody out, and a stolen token worked until it expired, with no way to stop it.

## Decision

**Rotation.** `AUTH_JWT_SECRET` is the key that signs new tokens. `AUTH_JWT_PREVIOUS_SECRETS` is an optional comma separated list (at most three, each at least 32 characters, never the current one) of keys that are still accepted for **verifying**. To rotate: move the current secret into `AUTH_JWT_PREVIOUS_SECRETS`, put a new secret in `AUTH_JWT_SECRET`, deploy; after the longest token lifetime has passed, remove the old one. All listed keys are always tried, so the time taken does not say which one matched.

**Revocation.** Revoking a user stores one number for that user: the second up to which their tokens are void. A token is void when its `iat` is at or before that second; a token issued later (a new login) works. So no token id is needed and the store holds at most one small document per user (`token_revocations`, written with `$max`, so a later revocation wins and the order of concurrent writes does not matter). To make this possible `iat` is now **mandatory** in a token (a number, not more than 60 seconds ahead of our clock).

- `POST /auth/revoke` (any signed-in user): "log out everywhere". It also ends the token that made the call.
- `POST /operator/users/:userId/revoke-tokens` (operator): ends all sessions of that user. The id must be a plain user id (never `system:*`). Revoking cannot move money, so one operator is enough.
- Both answer `204` and are limited to 10 per user per minute (ADR 0015).
- The authenticator checks the store only for a token that is otherwise valid, once per request. If the store fails, the request fails with an error; it is never let through. The application refuses to start without a store (`requireRevocation`).

## Consequences and limits

- One extra read of MongoDB per authenticated request (by `_id`). If it matters, a cache of a few seconds can be added; it delays a revocation by that time.
- A revocation covers the whole second: a token issued by the same user in the same second after the revocation is also void; the user simply signs in again.
- Records are never deleted (they are tiny). A TTL would need a maximum token lifetime that the verifier enforces; it does not yet.
- This is still HS256 with shared secrets: whoever can verify can also mint. A separate identity provider needs asymmetric keys and a `kid` header; this design does not rule that out.
- Revoking all tokens of a user is the only granularity; revoking one token (by id) is not possible.
- Not done: an alert on a rise of revocations, audit of who revoked whom (the operator's id is not stored).
