# ADR 0017: Hold on money from provider top-ups

Status: accepted.

## Problem

A chargeback can arrive days after a card top-up (ADR 0016). If the user has already sent the money on, the platform keeps the loss. The pattern to expect: top up with a card, immediately send the money to another account, dispute the payment.

## Decision

- Money that a wallet received from the provider less than `FUNDS_HOLD_SECONDS` ago cannot be spent. Older money, and money other users paid, is spendable at once.
- The rule is a **reserve on the debit**: a user payment from a wallet needs `balance >= amount + held`, where `held` is the sum of the wallet's provider top-ups younger than the hold, minus what the provider already took back from each. The reserve is part of the same atomic conditional debit as the balance check, so two payments cannot both pass.
- It applies to every way a user pays from their wallet: `POST /transfers` and the confirmation of an assistant draft (both go through `TransferService`).
- A refused payment answers `422 insufficient_funds` with a message that says funds from recent top-ups are on hold, so the user is not told they have too little money when they have, just not spendable yet.
- A hold of 0 (the default) switches it off. A real deployment should set it to cover the provider's dispute window it cares about (for example `86400` for a day); the setting is capped at 30 days.
- The provider taking money back is never delayed or limited by the hold (ADR 0016).

## Alarm

`chargebacks_total{outcome}` counts chargebacks as `applied`, `duplicate` or `already_reversed`. `wallets_overdrawn_total` counts chargebacks that left a wallet below zero, i.e. money the platform now has to recover. Alert on `increase(wallets_overdrawn_total[1h]) > 0` (see ADR 0013). With a hold in place this should be rare; each case means the hold was shorter than the dispute came.

## Limits

- A hold is a delay, not insurance. A dispute that arrives after the hold still costs the platform when the money was spent.
- Refunds (ADR 0012) and operator reversals are not held: a refund can only return what someone paid the wallet, up to that payment, so it does not turn held funds into spendable ones elsewhere.
- Everyone is treated the same: there is no shorter hold for trusted users. A per-wallet allowance that bounds the exposure exists (ADR 0019). Those need product rules (risk scoring, KYC).
- The hold is read in the same transaction as the debit. A top-up that arrives between the two only adds to the hold, so the race errs on the safe side.
- **Clocks.** The hold compares the time of the instance that handles the payment with the `createdAt` that the instance handling the top-up wrote. Instances whose clocks differ by a few seconds can disagree by that many seconds about the exact moment a hold ends. Against holds of hours this does not matter; with a hold of seconds, keep the instances' clocks in sync (NTP). Using the database's own time would remove the effect at the price of an extra round trip.
- The query uses the existing `(toAccountId, createdAt)` index on transfers; a wallet with a huge number of top-ups inside the hold window would make the sum slower.
