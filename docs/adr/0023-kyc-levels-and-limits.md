# ADR 0023: Verification levels (KYC) and limits

Status: accepted.

## Problem

Every user was treated the same, whether or not anybody knew who they were. The hold and its allowance (ADR 0017, 0019) bound what a single wallet can lose, but a person with many accounts has many allowances, and a payment service is normally required to limit what unverified people can do. The service does not check documents itself; that is the job of a specialised provider. What it must do is **record how far a user was verified and enforce what that level allows**.

## Decision

- A user has a level: `none` (the default for everyone), `basic` or `full`. An **operator** sets it with `PUT /operator/users/:userId/kyc` (`{ "level": "basic" }`), and the record keeps who set it and when. A user can never set their own. `GET /kyc` shows a user their own level and limits; `GET /operator/users/:userId/kyc` shows anyone's, to operators.
- `KYC_LIMITS` (JSON, optional) gives each level its limits, in minor units of the payment's currency:

  ```
  KYC_LIMITS={"none":{"perTransfer":"0","dailySend":"0"},"basic":{"perTransfer":"50000","dailySend":"100000"},"full":{}}
  ```

  `perTransfer` caps one payment, `dailySend` caps the sum a user sends in one UTC day. A missing limit is no limit. **All three levels must be written** (a forgotten level must not mean "unlimited"), and **a higher level may never allow less than a lower one**: the service refuses to start otherwise. Without `KYC_LIMITS` nobody is limited, as before.

- The check is part of the payment itself (`TransferService`), so it covers `POST /transfers` and the confirmation of an assistant draft alike; the assistant has no way around it. It runs before the debit, inside the same transaction. The day's total is raised in the same atomic step that checks it (one read and one conditional write in a snapshot transaction), so payments made at the same time cannot slip past the daily limit together, and a payment that fails afterwards (no money, for example) takes its count back with it. A repeated request with the same idempotency key is replayed and not counted twice.
- A refused payment answers `422 kyc_limit_exceeded`; the message names the level and which limit (per payment or per day), not the amounts. The user can read their limits at `GET /kyc`.
- **Not limited:** money coming in (provider top-ups: the money is already charged) and corrections (refunds, reversals, chargebacks): limiting them would only make errors harder to fix.
- Counters live in `kyc_usage`, one document per user, currency and day; MongoDB deletes each three days after its day starts. Levels live in `kyc_levels`.

## Consequences and limits

- One number for both currencies, in minor units (5000 is 50.00 EUR but also 50.00 USD). Different limits per currency need a different configuration.
- A change of level takes effect on the very next payment, in both directions.
- Raising a level is as sensitive as any operator action, but one operator can do it alone here. The record of who did it exists; a second approval, like the one for reversals (ADR 0018), is the natural next step. Lowering a level is always safe.
- Nothing here talks to a verification provider. A webhook from one (signed like ADR 0004) that sets the level would be a small addition on top; the rule that a user can never set their own level must stay.
- Limits count what is sent, not what is received, and not the total over a month or the number of payments.
- The wallet allowance (ADR 0019) is still per wallet, not per person; levels make it possible to give unverified users a small allowance and verified ones more, but that is not wired up.
- The day boundary is the UTC midnight of the handling instance's clock (see the note on clocks in ADR 0017): around midnight, two instances with drifting clocks can put a payment on different days.
- Rate-limited like other operator writes (30 per minute). An alert on a surge of `kyc_limit_exceeded` (ADR 0013, `domain_errors_total`) shows users who run into their limits.
