# ADR 0008: Model adapters and enabling the assistant by configuration

Status: accepted. Tested with fake `fetch` simulators only; **no live provider call was made** (see "Not verified").

## Decision

The agent depends on one small port (`LanguageModel`, `model.ts`). Everything provider-specific lives in `src/modules/assistant/models/` and is chosen by environment variables, so changing the model, even to a local one, is a configuration change.

| `ASSISTANT_PROVIDER` | Talks to                                                                       | Needs                                                     |
| -------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `disabled` (default) | nothing: assistant routes do not exist                                         |                                                           |
| `openai-compatible`  | OpenAI, Ollama, vLLM, llama.cpp, LM Studio... (`POST <base>/chat/completions`) | `ASSISTANT_BASE_URL`, `ASSISTANT_MODEL`; key optional     |
| `anthropic`          | Anthropic Messages API (`POST /v1/messages`)                                   | `ASSISTANT_MODEL`, `ASSISTANT_API_KEY`; base URL optional |
| `http`               | our own microservice (contract below)                                          | `ASSISTANT_BASE_URL` (full endpoint URL); key optional    |

Other variables: `ASSISTANT_ANTHROPIC_VERSION`, `ASSISTANT_REQUESTS_PER_MINUTE`, `ASSISTANT_TOKENS_PER_DAY`. Empty values count as unset.

## Rules every adapter follows

- Plain `fetch`, no SDK. The network is injected (`FetchLike`), so tests never touch it.
- The same `AbortSignal` goes to `fetch`: the agent's timeout really cancels the request.
- A non-2xx answer, non-JSON, a wrong shape or a response over 1 MB is a `ProviderError` whose message holds **no key, URL or body** (the agent reports only a fixed message to users).
- The API key goes only into a header. Config refuses a key with plain `http://` to anything but localhost.
- Usage is reported in tokens; OpenAI-compatible servers that omit it get an estimate (chars/3) so budgets and per-user limits still work.
- Arguments that are not valid JSON are passed on as raw text; the tool schema rejects them and the model can retry.
- Output is never trusted: the agent validates every response with `modelResponseSchema`.

## Conformance suite

`models/adapter-contract.test.ts` runs the same cases against a simulator of each provider (`describe.each`): text, tool calls, usage, output cap, tool list, tool results tied to call ids, abort, HTTP errors without leaks, garbage and oversized answers, missing usage. A new adapter is added by writing its simulator; it must pass without changes to the suite. Translator details have their own tests per adapter.

## Own microservice contract

`POST <url>` with JSON `{ system, messages, tools, maxOutputTokens }` (shapes from `model.ts`: messages are `user`, `assistant` with `toolCalls`, or `tool` with `toolCallId`; tools are `{ name, description, inputSchema }`). Answer `200` with `{ content, toolCalls: [{ id, name, arguments }], usage: { inputTokens, outputTokens } }`. Optional `Authorization: Bearer`.

## Not verified

- No request was sent to a real OpenAI-compatible server, Anthropic or a microservice. The wire formats come from the providers' documentation.
- The Anthropic version header default (`2026-10-21`) comes from the current API reference page; the long-lived older value is `2023-06-01`. If the API rejects it, set `ASSISTANT_ANTHROPIC_VERSION`.
- Small local models may call tools badly. The guard (strict schemas, step and call limits, dedupe) contains that, but answer quality needs a real try.
