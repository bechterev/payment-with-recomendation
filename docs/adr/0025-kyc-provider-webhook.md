# ADR 0025: The verification provider sets levels by a signed webhook

Status: accepted. Adds a path next to ADR 0024.

## Problem

Operators raising levels by hand (ADR 0023, 0024) does not scale, and the real decision is made by a verification provider, which also tells us when a user's verification expires or is withdrawn. We need to take that decision from the provider without opening a new way to forge it, and without events that arrive late or twice undoing newer decisions.

## Decision

- `POST /webhooks/kyc` with `{ "id", "userId", "level", "occurredAt" }` (strict: unknown fields are refused). `level` is `none`, `basic` or `full`; `occurredAt` is an ISO time.
- Same proof as the payment webhook (ADR 0004): header `x-kyc-signature: t=<unix seconds>,v1=<hex>`, an HMAC-SHA256 over `<t>.<raw body>`, five minutes of tolerance, nothing parsed before the signature is proven. The **secret is its own**, `KYC_WEBHOOK_SECRET` (at least 16 characters): the payment secret cannot forge a level and the other way round. Without the variable the route does not exist (`404`).
- The provider is the authority, in both directions: it may raise and lower, with **no second operator**. The two-operator rule guards a person acting alone; here the signed event is the second party.
- **Ordering.** An event is applied only if `occurredAt` is later than when the user's current level was set (`setAt`, whoever set it). Otherwise the answer is `200 {"status":"stale"}` and nothing changes. This covers a re-delivery (the same event is never newer than itself), events that arrive out of order, and an old event arriving after an operator's later lowering. An applied event stores the provider's `occurredAt` as `setAt` and `provider:kyc` as `setBy`.
- An event dated more than 60 seconds ahead of our clock is refused (`400`): it would pin the level and make every real later event look stale.
- **Pending operator requests.** An applied event rejects the user's pending request (`decidedBy: provider:kyc`, note "superseded by the verification provider") in the same transaction. Without that, approving an old request could move the level back below what the provider decided, and the rule "nothing else can raise a level while a request is pending" would no longer hold.
- Unknown users are fine (users exist as token subjects; there is no user table). A `userId` that cannot be a person (`system:*`) is refused.
- The new level applies to the next payment: limits read the level inside the payment's transaction (ADR 0023).

## Limits

- Ordering trusts the provider's clock against ours; a provider that is ahead of us by more than the 60 seconds is refused, and one that is behind can lose to an operator's change made at nearly the same moment. Real decisions are minutes or days apart.
- One shared secret: rotating it needs the provider to switch at the same time (no two-secret window yet).
- The event `id` is validated but not stored: ordering by time makes a store unnecessary for idempotency. An audit trail of provider events would need one.
- No metric of its own yet; applied and stale events are visible as `kyc_requests` rejections and in the request log.
