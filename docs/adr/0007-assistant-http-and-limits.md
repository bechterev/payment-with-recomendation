# ADR 0007: Assistant HTTP API, draft storage and per-user limits

Status: accepted. `AssistantModule` is **not imported by `AppModule` yet**: it needs a `LANGUAGE_MODEL` provider (a real model adapter, next step). Everything below is tested end to end with `ScriptedModel`.

## API

- `POST /assistant/messages` `{ message (1-2000 chars), history? (up to 10 turns of user/assistant text, 2000 chars each) }` returns `{ status, reason, reply, drafts[], usage: { totalTokens } }`. Strict body: unknown fields, a `tool` or `system` role, or oversized text are `400` before any model call. History comes from the client and is plain text only (the user is the principal; a forged turn can only mislead their own assistant, and the agent trims it to the input budget).
- `POST /transfer-drafts/:id/confirm`: the **only** way money moves for a draft. It is the user's own request, so a fooled model cannot call it (no tool exists for it). `200 { replayed, transfer }`; foreign and unknown drafts are the same `404 draft_not_found`; expired `410 draft_expired`; short funds `422 insufficient_funds` (the draft stays pending and can be confirmed after a top-up); double click or retry replays the same transfer.
- Drafts in a response come from server records. The model's wording ("Done, I sent it!") never reaches the UI as a fact.
- Failures: provider failure (`model_unavailable`, `model_invalid_response`) is `503 assistant_unavailable` with a fixed message and no upstream detail; a run that hit its own limits is a normal `200` with `status: "stopped"` and a `reason`.

## Per-user limits (`UsageLimiter`)

- Requests per minute (default 10) and tokens per UTC day (default 100 000), per user. Denied requests get `429` with `Retry-After` and a code (`rate_limited`, `daily_budget`), and never reach the model.
- **Reserve, then settle.** Before the model runs, the worst case of one request (the agent's whole-request budget, 5000) is reserved with one atomic conditional increment; afterwards the reservation is replaced by the tokens really used (including when the provider failed). So parallel requests cannot overshoot the daily budget, and an unexpected crash keeps the reservation charged (the safe direction). Settling is idempotent.
- Counters live in Mongo (`assistant_counters`) with a TTL index. The conditional increment is a single `updateOne` with an upsert: if the counter exists and is too high, the upsert collides on `_id` (duplicate key) which means "denied".

## Storage

Drafts are in `assistant_drafts` (int64 amounts, TTL index `purgeAt` = expiry + 30 days, kept for audit). The assistant uses the same Mongo client as the transfers module, obtained through the public `MONGO_CLIENT` token.

## Known limits

- Rate limiting is per user, not per IP; unauthenticated traffic is refused by auth first.
- Fixed windows (minute, UTC day): a burst at a window edge can reach 2x the per-minute rate. Fine for cost control; not a precise rate limiter.
- Conversation history is client-held. Server-side conversations (and a long-term memory) are a later decision.
