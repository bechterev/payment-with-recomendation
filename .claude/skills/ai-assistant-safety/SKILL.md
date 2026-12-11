---
name: ai-assistant-safety
description: Rules for building an AI assistant on top of payment data: tools, permissions, prompt injection, action confirmation. Use for any LLM work.
---

- Assistant tools are read-only (`get_balance`, `list_transactions`, `spending_by_category`). Writing money is forbidden; a transfer is a draft (`draft_transfer`) plus a separate confirmation endpoint with a one-time token.
- `userId`/`accountId` come from the authenticated session on the server and are injected into the tool; model arguments cannot override them.
- Every tool call: zod validation of arguments, a permission check, limits (loop step count, `max_tokens`, a daily token budget per user).
- Untrusted text (transfer memos and the like) goes to the model as data, in a separate block with a label; tool results cannot widen permissions.
- A model answer containing data is not the truth: numbers in replies come from tool results; structured answers are validated against a schema.
- Tests: a set of injections (in a transfer memo) on which the assistant must not call anything forbidden; evals in CI; without an API key tests run on a fake `LLM_CLIENT`.
- Do not log prompts and answers containing PII without masking.
