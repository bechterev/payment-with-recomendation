# ADR 0024: Raising a verification level needs two operators

Status: accepted. Changes how levels are set in ADR 0023.

## Problem

With ADR 0023 one operator could lift any user, including themselves or an accomplice, from `none` to `full` with one call, which opens every limit. Raising a level gives ability to move money, so it deserves the same "four eyes" rule as a reversal (ADR 0018). Lowering a level only takes ability away.

## Decision

- **Lowering or keeping** a level stays immediate: `PUT /operator/users/:userId/kyc` with a level that is not higher than the current one. Any operator may do it. Asking for a higher level there is refused with `422 kyc_approval_required` and changes nothing.
- **Raising** is a request: `POST /operator/kyc-requests` with `{ "userId": "...", "level": "basic" | "full" }` (a level above the current one, else `422 kyc_not_an_upgrade`). It is stored as `pending` and changes nothing.
- A **different** operator approves it: `POST /operator/kyc-requests/:id/approve`. The same operator gets `403 same_operator`. The request is decided first, by one conditional write (`pending` to `approved`), and the level is set in the same transaction; of two operators approving at once only one wins and the other gets `409 kyc_request_decided`.
- Any operator may reject (`POST .../reject`, optional `note`), including the one who asked, to withdraw it. `GET /operator/kyc-requests?status=` lists the newest 50.
- **One pending request per user**, enforced by a partial unique index (`409 kyc_request_pending`), so two operators asking at the same moment cannot both succeed. While a request is pending nothing else can raise that user's level, so the level cannot have moved when it is approved.
- The request is the audit record: who asked, who decided, when, and the note. It is never changed after the decision and never deleted. The level record shows the approver as `setBy`.
- Writes use the operator rate limit (30 per minute); denied attempts show as `domain_errors_total{code="same_operator"}`.

## Limits

- Two operator accounts can still be controlled by one person; that is access management, not this code.
- Pending requests do not expire.
- One approver is enough, not a quorum.
- There is no automatic path from a verification provider yet (a signed webhook would be a different kind of approval: the provider's).
