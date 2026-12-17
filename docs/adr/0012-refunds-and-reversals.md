# ADR 0012: Refunds and reversals

Status: accepted.

## Two different things

- **Refund**: the recipient of a payment sends all or part of it back. It is the recipient's own decision, so the recipient triggers it (`POST /transfers/:id/refund`). Partial and repeated refunds are allowed, up to the paid amount in total.
- **Reversal**: an operator undoes a whole payment (a mistake, a duplicate, a chargeback). It needs the `operator` role and a written reason, and since ADR 0018 it is a request that a second operator approves (`/operator/reversal-requests`). The original becomes `reversed`.

## Rules

- Both are **new transfers in the opposite direction**, with their own two ledger entries. Nothing already written is edited or deleted; the original keeps its entries. A refund has `kind: refund`, a reversal `kind: reversal`; both point to the payment through `relatedTransferId`. Records written before this change have no `kind` and are payments.
- Only an ordinary, completed payment can be corrected. A refund or a reversal cannot be refunded or reversed. A reversed payment cannot be refunded. A payment with any refund cannot be reversed (an operator must not undo money the recipient already returned).
- A payment from a provider (a top-up) cannot be **refunded**: sending that money to the provider is a payout, a different thing. An operator may **reverse** it (a chargeback).
- Who may refund: the owner of the account that received the payment. The payer, a stranger and a missing id all get the same 404, so nobody can probe other people's transfers.
- A correction needs the money: if the recipient already spent it, the refund or reversal fails with 422 `insufficient_funds` and nothing changes. Wallets never go negative.
- Idempotency works as for payments (`Idempotency-Key`, the same request replays, a different one is a 409). The request hash includes the kind of operation, so a refund key cannot collide with a payment key.

## Concurrency

Two writes decide the outcome and each is one conditional update, inside the same transaction as the money movement:

- `addRefunded`: increases the refunded total only if the total stays within the paid amount and the payment is completed;
- `markReversed`: changes the status only if it is completed and has no refunds.

So racing refunds cannot exceed the payment, two operators cannot both reverse it, and a refund and a reversal cannot both win. The service also checks first, to give clear errors; the conditional writes are what hold under load. Integration tests for this are in `adjustments.integration.test.ts` and need `npm run test:integration`.

## Roles

Tokens may carry `roles: ["operator"]`; any other role makes the token invalid (ADR 0011). A route is protected with `@RequireRole('operator')` together with `RolesGuard`; not signed in is 401, signed in without the role is 403.

## Not done

- A provider chargeback is handled by the webhook itself, not by a reversal: see ADR 0016.
- No audit trail beyond the reversal record (operator id, reason, time). Approval by a second person: see ADR 0018.
- Fees are not modelled, so nothing is kept back on a refund.
- The assistant has no refund or reversal tool, by design: it never moves money.
