# ADR 0032: Ledger audit and a mixed concurrent workload

Status: accepted. The audit and the workload run in the unit tests; the run on MongoDB is `npm run test:integration` and has to be run where a database is.

## Why

The integration tests already prove single guarantees under concurrency: 50 debits never overdraw, 20 deliveries of one event credit once, racing refunds fit into what is left. What they do not prove is what happens when everything happens at once: payments, replays, top-ups delivered twice, refunds, reversals and chargebacks on the same few accounts, in an order nobody chose. A bug that needs two different operations to overlap (a refund racing a reversal racing a chargeback) shows up only there, and shows up as books that no longer add up, not as an exception.

So the test does not check results one by one. It runs a lot of mixed work, then asks the books whether they are consistent.

## The audit (`auditLedger`, `audit.ts`)

A pure function over a snapshot (accounts with their cached balance and opening balance, transfers, ledger entries, idempotency keys). It returns violations, empty when the books are consistent:

| Rule                                         | What it says                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `transfer_entries_mismatch`                  | Every transfer has exactly one debit on its source and one credit on its destination, both of its amount and currency.                      |
| `entry_without_transfer` and more            | No entry for a missing transfer or account; an entry is in its account's currency.                                                          |
| `balance_mismatch`                           | Each cached balance equals its opening balance plus credits minus debits.                                                                   |
| `money_not_conserved`                        | Per currency, the balances add up to what the openings added up to: nothing made, nothing lost.                                             |
| `negative_wallet`                            | A wallet is below zero only if a chargeback debited it.                                                                                     |
| `refunded_total_mismatch`, `over_refunded`   | A payment's refunded total is the sum of its refunds and chargebacks, and never more than the payment.                                      |
| `reversal_mismatch`, `reversed_with_refunds` | A payment is `reversed` exactly when one reversal of the same amount, in the opposite direction, exists; a reversed payment has no refunds. |
| `unexpected_status`                          | Only completed and reversed transfers are stored.                                                                                           |
| key rules                                    | No idempotency key points at a missing transfer, none is stored twice, a transfer has at most one.                                          |

It only reads. It is also the first piece of a reconciliation job for production: the same function over a snapshot of the live database (`mongo/audit-reader.ts`, which is only a consistent picture while nothing writes). Running it on a schedule against a replica or a quiet moment is not built yet.

The audit is tested the way the risk rules are: a healthy ledger that went through every kind of operation reports nothing, and every kind of deliberate corruption (a lost entry, a drifted balance, a double reversal, a credit on the wrong account...) are each found. Mutating the audit's own conditions breaks those tests.

## The workload (`testing/workload.ts`)

Seeded and repeatable. Eight kinds of request: a payment, the same payment sent again, a top-up, the same top-up delivered again, a refund (full or partial), a reversal, a chargeback and the same chargeback again. They run in waves; all requests of a wave start together. Refusals the rules call for (no funds, nothing left to refund, not reversible, already reversed) are counted by name; anything else is `unexpected` and must stay empty. A run that never refunds or never replays proves little, so the tests also assert that each kind of request succeeded at least once.

## Where it runs

- `workload.test.ts`: on the in-memory store, four seeds, in every `npm test`. Its transactions are serialised, so it tests the workload and the audit, not concurrency.
- `mongo/stress.integration.test.ts`: on MongoDB, three seeds of 10 waves of 60 requests, a burst of 3 waves of 120, and a test that damage done behind the services' back (one `$inc` on a balance) is noticed.

## Limits

- The workload is random, not adversarial. It cannot find a bug that needs one specific interleaving it does not produce; more seeds and more waves make that less likely, not impossible.
- Everything runs inside one process against one MongoDB. Several app instances, network failures in the middle of a transaction and a failover of the replica set are not covered.
- The audit checks consistency, not correctness: a payment that went to the wrong account with correct entries is consistent. Fraud, limits (KYC, the funds hold) and who may do what are tested elsewhere.
- Not covered: transfers that carry KYC limits or the funds-hold reserve (the workload uses no policy), and operator-approved reversal requests.
