# ADR 0016: Chargebacks from the provider

Status: accepted.

## Problem

A cardholder can dispute a card payment, win, and the provider takes the money back. Until now the only way to undo a top-up was an operator reversal, found and done by hand. The ledger has to show what the provider did, also when the user already spent the money.

## Decision

- The webhook accepts a second event, `payment.charged_back`: `{ id, type, paymentId, amount }`, where `paymentId` is the id of the `payment.succeeded` event that credited the wallet. It is signed and strictly validated like the first one (ADR 0004).
- A chargeback is a **new transfer wallet -> provider account** (`kind: "chargeback"`, `relatedTransferId` = the top-up, owner `system:psp`). The top-up keeps its entries; its `refundedMinor` counts how much was charged back, using the same atomic conditional write as refunds (ADR 0012). Partial and repeated chargebacks are fine up to the paid amount, never beyond, also when events race.
- The wallet **may go below zero**. The provider takes the money whether or not the user still has it, and the ledger must say so; refusing would leave the books wrong or the event stuck. This is the only place that skips the balance condition (`debit(..., { allowOverdraft: true })`); every user payment keeps the conditional debit. A negative wallet cannot pay (its debits fail) until it is topped up above zero again.
- Idempotency: the key is `chargeback:<event id>` under the provider owner, so the same event replays (`200 {"status":"duplicate"}`), the same id with another payment or amount is `409`, and chargeback keys share the table with payment event ids, so the schema refuses any provider event id that starts with `chargeback:` (otherwise a payment id `chargeback:X` and a chargeback id `X` would clash).
- The response of a new chargeback is `200 {"status":"charged_back"}`.

## Failure answers

| Case                                                                                               | Answer                   | Why                                                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Payment event not known yet                                                                        | 404 `transfer_not_found` | Events can arrive out of order; the provider retries and succeeds once the top-up exists.                              |
| The top-up was already reversed by an operator                                                     | 200 `already_reversed`   | Nothing is left to take back and nothing needs a person; a 4xx would make the provider retry for days. No money moves. |
| More than was paid (in total)                                                                      | 422 `refund_too_large`   | Loud on purpose: a chargeback we cannot apply must be looked at, not swallowed.                                        |
| Other currency than the payment                                                                    | 422 `currency_mismatch`  |                                                                                                                        |
| `paymentId` names something that is not a provider top-up, or a top-up that did not go to a wallet | 422 `not_refundable`     |                                                                                                                        |
| Not signed, or signed wrongly                                                                      | 401                      | Nothing is parsed or looked up before the signature is proven.                                                         |

A permanent 4xx makes some providers retry for days. Watch `domain_errors_total{code="refund_too_large"}` and `{code="not_refundable"}` (ADR 0013): they mean a dispute that needs a person.

## Limits

- A negative wallet is a debt, nothing more: no collection, no notice to the user, no limit on how far it can go. Those are product and compliance decisions.
- **Fraud exposure is open-ended.** Someone can top up with a card, send the money on to a second account, and dispute the payment: the chargeback succeeds and the platform keeps the loss. Top-ups are not rate-limited by this service (the provider decides who may pay), but nothing here stops a pattern of top-up, spend, dispute across many users. Two mitigations exist (ADR 0017): payments cannot spend freshly topped-up money for `FUNDS_HOLD_SECONDS`, and `wallets_overdrawn_total` counts every chargeback that leaves a wallet negative. A limit on exposure per wallet is ADR 0019; per person across accounts is still open.
- Money the user already sent on (to another wallet) is not clawed back from the recipient; the platform carries the loss. Recovering it is a separate, human process.
- Chargeback fees and the provider's own dispute states (`won`, `lost`, evidence) are not modelled; only the final "money was taken back" event is.
- An operator reversal of a top-up that was partly charged back is refused (the same rule as for refunds).
- `spending_summary` (the assistant's totals) counts payments only; refunds, reversals and chargebacks correct a payment and are not treated as spending or income.
- Balances are 64-bit integers: an extreme stream of signed events could overflow `$inc`. Amounts are capped at 18 digits per event, but there is no cap on a balance.
