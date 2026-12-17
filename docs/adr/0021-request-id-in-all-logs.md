# ADR 0021: One request id in every log line

Status: accepted. Extends ADR 0013.

## Problem

ADR 0013 gave every request an id and a JSON log line. But the other things the service logs went out in Nest's own plain-text format with no id: the assistant's run line (ADR 0007), unhandled errors, start-up. During an incident the request line said "500" and the line that said why could not be matched to it, and one log stream mixed JSON with text.

## Decision

- The request id lives in an `AsyncLocalStorage` entered by the request middleware, so everything the request starts, also after `await`, can read it (`currentRequestId()`). Two requests at the same time do not mix.
- `AppLogger` replaces Nest's logger (`NestFactory.create(..., { logger })`). Every message becomes one JSON line: `ts, level, msg, context` and, inside a request, `requestId`. It is the same shape as the request line, so one query on `requestId` finds all lines of a request.
- Unhandled errors are logged with the error's **name and the code locations**, never its message: a database error can repeat the values of a document (account numbers, keys). The stack is cut to 2000 characters, a message to 2000. A line break in a message cannot start a second line, because the whole line is JSON.
- Nothing else changes: the request line, the metrics, the ban on logging bodies, headers and amounts (ADR 0013).

## Consequences and limits

- Without the message, some failures need the code location plus the request id and a reproduction to understand. This is the price of not writing data into logs.
- The id is not sent on to other services (the model provider, the PSP). Doing so would need an outgoing header and agreement with the receiver.
- This is correlation, not tracing: no spans, no timings of inner steps, no shipping of logs to a collector. Those need OpenTelemetry and an infrastructure choice.
- Lines written outside a request (start-up, shutdown) have no `requestId`, by design.
