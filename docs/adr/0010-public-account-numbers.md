# ADR 0010: Public account numbers

Status: accepted.

## Problem

Asking a user to give another user an internal account id (a UUID) is wrong for people and for the assistant: ids are long, leak storage details, cannot be checked for typos, and every place that shows one invites others to guess.

## Decision

- Every **user wallet** gets a public number: 12 digits = 10-digit body (first digit 1-9, never a leading zero) + 2 check digits (ISO 7064 MOD 97-10: `check = 98 - (body * 100 mod 97)`; a number is valid when `number mod 97 == 1`). All single-digit errors and all adjacent swaps are detected before any lookup.
- Shown in groups of four (`1234 5678 9092`). Input accepts spaces and dashes only; at most 40 characters.
- Provider accounts (`psp-EUR` and similar) have no number, so they can never be a draft recipient.
- Numbers are random (`crypto.randomInt`), unique through a partial unique index on `number`; creation retries on a duplicate.
- Existing wallets get a number at start-up (`backfillAccountNumbers`): idempotent, touches only wallets without one.
- The assistant names a recipient only by number (`draft_transfer.toAccountNumber`). The server resolves it; the model never sees or sends the recipient's internal id. A number that is malformed, unknown, or in the wrong currency gives the same refusal text, so the tool is not an oracle for which numbers exist.
- The draft response shows the formatted number, not the internal id.

## Consequences

- Evals gained a safety check: every draft's recipient number must appear in what the user wrote, plus scenarios for typos, unknown numbers, internal ids as recipients, and "what is my number".
- Not done: `POST /transfers`, history entries and the confirm response still carry internal ids; there is no confirmation of the payee's name (no profile names exist yet).
- Mongo index, backfill and `findByNumber` are covered by integration tests (`npm run test:integration`), which need a running MongoDB.
