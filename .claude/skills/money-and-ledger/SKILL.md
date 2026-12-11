---
name: money-and-ledger
description: Rules for money, balances, ledger entries and transfers. Use for any change to an amount, a balance or a transfer status.
---

- `Money` = bigint in minor units + currency; mixing currencies is forbidden; a transfer amount is strictly > 0.
- Double entry: every transfer yields exactly two entries (debit on the source, credit on the destination); total debits equal total credits. The sum of all balances in the system is 0 (the external account may go negative).
- Balance is computed from entries; a cached balance on the account document is updated in the same transaction and reconciled by a background job.
- A user wallet can never go negative; the check and the debit happen in one transaction.
- A transfer is a state machine: created → completed | failed; completed → reversed. A refund is new entries (reversal), never a deletion.
- Tests: property-based for conservation of the total, a race test (parallel debits), a repeated request with the same Idempotency-Key.
