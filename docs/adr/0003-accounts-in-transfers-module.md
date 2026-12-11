# ADR 0003: Accounts live in the transfers module (for now)

Status: accepted.

- **Where.** Account creation and reads sit next to transfers because both operate on the same `accounts` collection and its cached balance. Splitting would force a shared collection type across modules. Split it when the boundary starts to hurt (e.g. a separate team or service).
- **One wallet per owner and currency.** Enforced by a partial unique index `(ownerId, currency)` where `kind = 'wallet'`; external (provider) accounts are exempt. This makes `POST /accounts` naturally idempotent: first call `201`, repeats `200` with the same wallet. A concurrent duplicate hits the index, the service re-reads the winner.
- **Server-generated ids, caller-owned.** The id is a random UUID chosen by the server; `ownerId` comes only from the auth guard; the API never exposes `ownerId`.
- **No existence leaks.** Reading someone else's account and reading a non-existent one return the same `404`.
- **Balance is read-only over HTTP.** Balances change only through transfers (ledger + conditional update). There is intentionally no endpoint to fund a wallet yet: top-ups arrive with the payment-provider webhook.
