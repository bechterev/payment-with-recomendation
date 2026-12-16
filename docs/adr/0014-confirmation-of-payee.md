# ADR 0014: Confirmation of payee

Status: accepted.

## Problem

An account number is easy to mistype or to be tricked into (a scam can hand a victim a number). The check digits catch typos, not a wrong but valid number. The person paying should see WHO is about to receive the money before confirming.

## Decision

- A **profile** is one display name per user (`PUT /profile`, `GET /profile`): 1-60 characters, letters of any script, spaces, `.`, `'`, `-`; no digits, markup or invisible characters.
- Other people only ever see a **masked** name: first word and the first letter of the last word (`Bob Keller` -> `Bob K.`, a single word `Bob` -> `B***`). The full name is never returned by any route.
- `GET /accounts/lookup?number=...` returns `{ number, currency, holder? }` for a wallet number: no internal id, no owner id, no balance. `holder` is missing when the owner set no name. Unknown numbers and provider accounts both answer 404.
- The assistant's drafts carry `toHolder` (masked) next to `toAccountNumber`, and the draft tool tells the model `recipientName`, so the user is asked "send 5.00 EUR to 7391 0284 6479 (Bob K.)?" before confirming.

## Limits

- The name is self-declared, not verified (no KYC): it helps against typos and sloppy scams, not against a recipient who lies about their name.
- `lookup` lets any signed-in user learn the masked name behind a valid number. The numbers are random and 10 digits long, and lookups are limited to 20 per minute per user (ADR 0015); many accounts still mean many budgets.
- No "name does not match" check (the payer typing the expected name); the user compares by eye.
