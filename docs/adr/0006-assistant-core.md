# ADR 0006: Assistant core: tools, drafts and a guarded agent loop, behind a provider-neutral model port

Status: accepted (core only; HTTP endpoints, persistence of drafts and real model adapters come next).

## Model independence

The agent talks only to `LanguageModel` (`src/modules/assistant/model.ts`): `complete({ system, messages, tools, maxOutputTokens, signal })` returns text, tool calls and token usage. Nothing in the module names a vendor. A real adapter translates this shape to one provider, to any OpenAI-compatible server (this covers local runtimes such as Ollama, vLLM or llama.cpp), or to our own model microservice over HTTP. Because a remote adapter can return garbage, **every response is validated** (`modelResponseSchema`) and a failure is a safe stop, not a crash. All tests run on `ScriptedModel`: deterministic, free, offline.

## The model cannot move money

- Tools: `list_accounts`, `get_account`, `list_history`, `spending_summary` (read) and `draft_transfer` (prepares a draft). There is **no tool that executes a transfer**; a test asserts the registry's only non-read tool is `draft_transfer`.
- A draft is a pending record with a time-to-live. `DraftService.confirm` is called by the user's own request (HTTP endpoint comes next); it runs the normal `TransferService` with the draft id as idempotency key, so a double click or retry replays instead of paying twice. Foreign and unknown drafts are indistinguishable (not found); expired drafts are refused; an already confirmed draft replays.
- The worst a fooled model can do (for example, after obeying text planted in data) is create a draft that the user sees and can ignore. The UI renders drafts from `result.drafts` (server records), never from the model's wording.
- `userId` is injected by the server into the tool context. It is not in any tool schema, schemas are strict (a `userId` argument is rejected), and every tool goes through services that check ownership.
- Totals are computed by the server (`spending_summary`), not by the model.

## Guard (all limits are config, defaults in `DEFAULT_LIMITS`)

Per request: max model calls (6), max executed tool calls (8), output cap per call (500), **whole-request token budget of 5000** taken from the provider's reported usage, estimated input cap per call (3500) with oldest-turn trimming (history windows always open on a user turn), tool and model timeouts (the model call is aborted via `AbortSignal`), and a cap on one tool result (4000 characters; oversized results become an error so the model asks for less).

### Why 5000 works

The system prompt and tool specs (about 800 tokens) are re-sent on every model call, so the budget is spent mostly on them: a one-lookup question costs about 2-3k, a look-up-then-draft flow about 4k. To keep that true, tests pin the fixed part at 850 tokens or less, the limits must be mutually consistent (one full call fits the whole budget), and `list_history` returns at most 10 items (5 by default). A harder question simply stops with `token_budget` and a fixed message asking for something narrower. Measure real usage on a real model and adjust; the budget is configuration.
Identical calls (same tool, same arguments regardless of key order) run once; repeats get a short "duplicate" note, do not count against the tool limit, and too many of them stop the run as `looping`. Tool errors become small stable codes for the model (`account_not_found`, `tool_timeout`, `tool_failed`, ...); an unexpected error's message is never shown to the model or the user. A stopped run returns a fixed user-facing message and a `reason`, never partial model text.

## Known limits

- Token estimation is a rough characters-based heuristic; the provider's usage is the source of truth for the budget.
- A crash between committing a confirmed transfer and marking the draft confirmed leaves the draft `pending`. Confirming again, however late, replays the transfer and marks the draft: expiry refuses only a draft whose key (`draft:<id>`) has no transfer yet. It used to report "expired", which invited the user to pay a second time. What is left: a confirmation that arrives after expiry while an earlier one, sent in time, is still committing can still be told "expired" (the earlier request itself reports success). And what runs after a transfer (the risk assessment) is not repeated for the replay, so a crash there leaves that payment unassessed.
- `draft_transfer` does not check that the destination account exists; the failure surfaces at confirmation.
- Tool results are data, but a model can still be steered by text in them. Today no free text from other users exists in the data (transfers have no memo). Adding memos or contact names requires revisiting this ADR (see ADR 0031, which also covers the one text of another user that does reach the model: the masked recipient name).
