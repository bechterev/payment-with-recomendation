# ADR 0019: An allowance inside the funds hold

Status: accepted. Extends ADR 0017.

## Problem

ADR 0016 left fraud exposure open: a user can top up with a card, send the money on and dispute the payment. The hold (ADR 0017) delays spending, but it is all or nothing. With the hold on, a user cannot spend any fresh money, which is harsh for honest users. With it off, the loss from one user is not bounded at all.

## Decision

- New setting `FUNDS_HOLD_ALLOWANCE_MINOR` (integer, minor units, default 0, at most 18 digits). Of the money a wallet received from the provider inside the hold window, that much may be spent at once.
- The held amount becomes `max(0, recent top-ups - taken back - allowance)`. It is still the reserve of the atomic debit (ADR 0017), so two parallel payments cannot both use the allowance.
- The allowance is per wallet and shared by all its recent top-ups: three top-ups do not give three allowances.
- So what a user can send away before a dispute is at most the allowance (plus their own older money, which was never at risk). A chargeback then drives the wallet at most as negative as that allowance, for money the provider took from top-ups inside the window.
- With `FUNDS_HOLD_SECONDS=0` there is no hold and the allowance has no effect.

## Limits

- One number for all currencies: it is in minor units, so 5000 is 50.00 EUR but 5000 JPY. If currencies with different scales matter, the allowance needs to be per currency.
- The bound is per wallet. A fraudster with many accounts has many allowances; limiting that needs identity (KYC, device, card fingerprint). KYC levels now exist (ADR 0023) but the allowance does not depend on them.
- Disputes that arrive after the hold window are not covered, as in ADR 0017.
- Chargebacks are still applied in full whatever the wallet holds (ADR 0016).
