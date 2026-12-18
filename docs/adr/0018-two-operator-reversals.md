# ADR 0018: Reversals need two operators

## Status

Accepted. Changes the reversal route of ADR 0012.

## Context

A reversal takes a whole payment back from the recipient. Until now one operator could do it with one call. A single stolen or careless operator token could therefore move money. Payment teams usually require a "four eyes" rule for such actions.

## Decision

- An operator **asks** (`POST /operator/reversal-requests`, `Idempotency-Key` required, body `{transferId, reason}`). Nothing moves. The request is stored as `pending`.
- A **different** operator **approves** (`POST /operator/reversal-requests/:id/approve`). The same operator gets `403 same_operator`. Approval and the reversal run in one transaction: the request is decided first (one conditional write, `pending` to `approved`), then the reversal is made. If the reversal is impossible (for example the recipient was refunded in the meantime), the whole transaction rolls back and the request stays `pending`.
- Any operator may **reject** a pending request (`POST .../reject`, optional `note`), including the one who asked, to withdraw it.
- `GET /operator/reversal-requests?status=` lists the newest 50.
- Only one pending request per payment (`409 reversal_already_requested`). A decided request is never changed or deleted; it records who asked, who decided, when, why and the resulting reversal. Two operators racing to approve: exactly one wins, the other gets `409 reversal_request_decided`. A repeated approval by the same approver returns the same reversal.
- The one-pending-request rule is also enforced by a partial unique index on `transferId` (pending only), so two operators asking at the same moment cannot both succeed. A database that already holds two pending requests for one payment cannot create this index at start-up: decide one of them first.
- The old `POST /operator/transfers/:id/reverse` is removed (404).
- Requests for payments that could never be reversed are refused at once, with the same errors as before.

## Consequences

- Denied attempts are visible as `domain_errors_total{code="same_operator"}` (ADR 0013); an alert on it is worth adding.
- Limits: the request collection is the audit record, there is no separate audit log; pending requests do not expire; one approver is enough (not a quorum); two operator accounts can still be controlled by one person, which is an access-management matter.
- Integration tests: `mongo/reversal-requests.integration.test.ts` (`npm run test:integration`).
