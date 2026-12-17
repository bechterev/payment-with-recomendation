# ADR 0004: Top-ups arrive as signed PSP webhooks and are ordinary ledger transfers

Status: accepted.

- **Authenticity.** `POST /webhooks/psp` has no user auth. The provider proves itself with `X-PSP-Signature: t=<unix seconds>,v1=<hex>`, where `v1 = HMAC-SHA256(secret, "<t>." + rawBody)`. We verify the **exact bytes received** (`rawBody: true`), compare in constant time, and reject timestamps more than 5 minutes away in either direction, so a captured request cannot be replayed later. Nothing is parsed or looked up before the signature is proven.
- **Exactly-once crediting.** A successful payment is a transfer from the provider account `psp-<currency>` to the wallet, executed by the existing `TransferService`. The provider's event id is the idempotency key (owner `system:psp`), so a re-delivered event replays (`200 {"status":"duplicate"}`) instead of crediting twice, concurrent deliveries are safe, and the same id with a different payload is `409`. Atomicity and the ledger come from the same code path as user transfers; there is no second way to change a balance.
- **Provider accounts.** One external account per currency, id `psp-EUR` / `psp-USD`, owned by the reserved owner `system:psp`, provisioned on start (insert-only upsert). It may go negative: it mirrors money the provider holds for us.
- **Reserved identity.** Owner ids starting with `system:` can never be issued by the auth guard, so no caller can spend from the provider account through `/transfers`. Real authentication must keep this rule.
- **Strict events.** Only `payment.succeeded` (and, since ADR 0016, `payment.charged_back`) is accepted; unknown types or fields are `400`, not silently ignored. A signed event for a missing wallet is `404`.
- **Wallets only.** A top-up is refused (404, like a missing wallet) when its target is not a user wallet, so a signed event cannot credit another provider account. The check sits in the transfer transaction (`toMustBeWallet`).
- **Consequence to remember.** The webhook trusts a correctly signed event completely (including the wallet id). The secret (`PSP_WEBHOOK_SECRET`, at least 16 chars) must be rotated and stored like a password.
