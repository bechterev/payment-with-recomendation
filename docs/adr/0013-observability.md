# ADR 0013: Observability

Status: accepted.

## What exists

- **Request id.** Every response has `x-request-id`. A well-formed incoming id (8-64 of `A-Za-z0-9._-`) is kept so a trace can cross services; anything else is replaced, so a caller cannot inject text into logs or headers.
- **One JSON log line per request**, to standard output: `ts, level, msg, requestId, method, route, status, durationMs`, plus `userId` when the caller was authenticated and `code` for an expected domain error. `level` is `error` for 5xx.
- **Metrics** at `GET /metrics` (Prometheus text format; needs the `operator` role, because what a payment service is doing is not public):
  - `http_requests_total{method,route,status}`
  - `http_request_duration_seconds{method,route}` (histogram)
  - `domain_errors_total{code}` (`insufficient_funds`, `refund_too_large`, `idempotency_conflict`, ...)
- **Health.** `GET /health` (liveness, no login) and `GET /health/ready` (the database answers a ping within 2 seconds; 503 without any detail otherwise). Probes are counted but not logged.
- The assistant keeps its own per-run line (ADR 0007), now next to these. Since ADR 0021 it and every other log message are JSON lines that carry the `requestId`.

## What is deliberately not recorded

Query strings, headers (so no tokens or cookies), request and response bodies, error messages, raw paths, account numbers and amounts. The `route` is always the **pattern** (`/transfers/:id/refund`), and anything unmatched is `unmatched`; this keeps ids out of the logs and the number of metric series bounded. Method labels outside the standard set become `OTHER`.

## Useful alerts (Prometheus)

- error rate: `sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) > 0.01`
- slow payments: `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{route="/transfers"}[5m]))) > 1`
- money trouble: `increase(domain_errors_total{code="insufficient_funds"}[15m])` far above normal, or any rise of `idempotency_conflict` (clients reusing keys wrongly)
- attacks and broken clients: `sum(rate(http_requests_total{status=~"401|403"}[5m]))`
- chargebacks that cost money: `increase(wallets_overdrawn_total[1h]) > 0`; unusual chargeback volume: `sum(rate(chargebacks_total{outcome="applied"}[1h]))`
- an operator trying to approve their own reversal request: `increase(domain_errors_total{code="same_operator"}[1h]) > 0` (ADR 0018)
- the service is up but cannot work: readiness probe failing.

## Limits

- Metrics live in the process memory and restart from zero; with several instances each is scraped separately and summed by Prometheus.
- No distributed tracing (the id is not forwarded to other services, ADR 0021), no log shipping, no business metrics such as "money moved per hour" (they can be derived from the ledger).
- No rate limiting of failed logins and no audit log of operator actions beyond the reversal requests (ADR 0018).
