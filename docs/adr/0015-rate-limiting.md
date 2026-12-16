# ADR 0015: Rate limiting

Status: accepted.

## Problem

A signed-in user could call `GET /accounts/lookup` as fast as the server answers and learn which account numbers exist and who owns them (ADR 0014), or hammer the routes that move money. Only the assistant had a limit (ADR 0007).

## Decision

- A `RateLimiter` port (`hit(subject, rule) -> { allowed, retryAfterSeconds }`) in `shared`, with an in-memory implementation (tests) and a MongoDB one (production, shared by every instance).
- A route opts in with `@RateLimit({ name, limit, windowSeconds })` and `RateLimitGuard`, listed **after** `AuthGuard`. The budget is per signed-in user and per rule, so one noisy user never blocks another and one route never eats another's budget.
- Over the limit: `429 { statusCode, code: "rate_limited", message }` with `Retry-After`. The code also reaches the log line and `domain_errors_total` (ADR 0013).
- Rules (per user, per minute): `lookup` 20, `transfer` 30, `refund` 30, `reversal` 30, `profile` 10 (in `transfers/http/rate-rules.ts`, with a test that their names are distinct), and `confirm` (assistant draft confirmation) 30, defined next to its route in the assistant module because modules do not import each other's internals. Two routes that reuse a name would share one budget, so keep names unique. The rules are not environment settings: they protect against abuse, so a deployment should not be able to switch them off by accident.
- Not limited: reads of the user's own data, and the PSP webhook (it proves itself by signature, not by user, and the provider may legitimately burst).
- Every attempt counts, including requests refused as invalid (a guard runs before body validation), so malformed probing is not free.

## How it is counted

Fixed windows aligned to the epoch. In MongoDB one document per (rule, user, window) in `rate_limits`, updated with a single atomic `findOneAndUpdate` (`$inc`, upsert), so concurrent requests, also from different instances, cannot both slip under the limit. Two first hits of a window may race to create the document: the loser gets a duplicate-key error and retries the increment. A TTL index (`expiresAt`) lets MongoDB delete old counters.

## Fails closed

- A guard that runs without a signed-in user answers 401 (a route wired in the wrong order is refused, not opened).
- If the counter store fails, the request fails (500). The service cannot move money without its database anyway, so there is nothing to keep available by failing open.
- A rule with a zero, fractional or negative limit or window is rejected when the application starts (the decorator validates it), not at the first request.

## Limits

- Fixed windows allow a burst at a window edge of up to twice the limit within a short span. Fine for abuse protection, not a precise rate limiter.
- Per user, not per IP: unauthenticated traffic is not limited here (it is refused by auth before it costs anything but a signature check). There is no per-IP limit because that needs a trusted-proxy setup that depends on the deployment.
- An attacker with many accounts has many budgets. Opening accounts is what to watch for next (monitor `domain_errors_total{code="rate_limited"}` and the number of new wallets).
- Each limited request costs one MongoDB write. At much higher volume move the counters to a cache such as Redis behind the same port.
