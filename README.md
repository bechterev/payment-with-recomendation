# payment-with-recomendation

A learning payment service (NestJS + MongoDB) with an AI assistant. Rules and workflow: `CLAUDE.md`.

## Quick start

```
nvm use && npm install
git config core.hooksPath .githooks
npm run check
docker compose up -d   # MongoDB replica set (needed for transactions)
```

## Run

```
docker compose up -d
export MONGODB_URI='mongodb://localhost:27017/?directConnection=true'
export PSP_WEBHOOK_SECRET='at-least-16-characters-long'   # required, min 16 chars
export AUTH_JWT_SECRET='at-least-32-characters-long-random-string'   # required, min 32 chars; signs and checks bearer tokens
npm run dev            # or: npm run build && npm start

# open wallets (idempotent: one wallet per owner and currency)
# tokens for two users (development helper; a real login service would issue these)
ALICE="Authorization: Bearer $(npm run --silent token -- alice)"
BOB="Authorization: Bearer $(npm run --silent token -- bob)"

curl -X POST localhost:3000/accounts -H "$ALICE" -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl -X POST localhost:3000/accounts -H "$BOB" -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl localhost:3000/accounts -H "$ALICE"          # list own accounts and balances
curl 'localhost:3000/accounts/<alice-id>/history?limit=20' -H "$ALICE"   # newest first; pass nextCursor as ?cursor= for older pages

# move money (from your account id, to the recipient's public account number)
curl -X POST localhost:3000/transfers \
  -H "$ALICE" -H 'idempotency-key: demo-1' -H 'content-type: application/json' \
  -d '{"fromAccountId":"<alice-id>","toAccountNumber":"<bob-number>","amount":{"value":"100","currency":"EUR"}}'
```

New wallets start empty. Fund one by simulating the payment provider (signed webhook, see ADR 0004):

```
BODY='{"id":"evt_1","type":"payment.succeeded","walletId":"<alice-id>","amount":{"value":"10000","currency":"EUR"}}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$PSP_WEBHOOK_SECRET" -hex | sed 's/^.* //')
curl -X POST localhost:3000/webhooks/psp -H 'content-type: application/json' \
  -H "x-psp-signature: t=$TS,v1=$SIG" -d "$BODY"
# send it again: {"status":"duplicate"} and the balance does not change
```

Every wallet has a public **account number** (12 digits with check digits, shown as `1234 5678 9092`, see ADR 0010). It is in the account response as `number`; this is what you give to someone who wants to pay you. The assistant names recipients only by this number.

Names and checks (ADR 0014): `PUT /profile {"displayName":"Bob Keller"}` sets your name; others see only `Bob K.`. Before paying, `GET /accounts/lookup?number=<number>` shows the currency and the masked holder, and assistant drafts show the holder next to the number.

Limits (ADR 0015): lookups, transfers, refunds, reversals, draft confirmations and profile changes are limited per user per minute; over the limit you get `429` with `Retry-After`.

Chargebacks (ADR 0016): the PSP webhook also accepts `payment.charged_back` (`{ id, type, paymentId, amount }`, `paymentId` = the id of the `payment.succeeded` event). The money is taken back from the wallet even if it was spent, so the balance can go negative; a negative wallet cannot pay until topped up.

Hold (ADR 0017): set `FUNDS_HOLD_SECONDS` (for example `86400`) and money that arrived from a card top-up cannot be spent until that time has passed; a payment that would touch it gets `422 insufficient_funds` saying the funds are on hold. `0` (the default) switches it off.

Operations (ADR 0013): every response has `x-request-id`; one JSON log line per request on stdout; `GET /health` and `GET /health/ready` for probes; `GET /metrics` (Prometheus format, operator token) for request counts, durations and domain error codes.

Corrections (ADR 0012). A refund and a reversal are new transfers in the opposite direction; nothing already written is changed:

```
# the recipient (bob) sends part of a payment back; omit the body to refund everything that is left
curl -X POST localhost:3000/transfers/<payment-id>/refund -H "$BOB" -H 'idempotency-key: refund-1' \
  -H 'content-type: application/json' -d '{"amount":{"value":"150","currency":"EUR"}}'

# an operator (token with "roles":["operator"]) asks to undo a whole payment (ADR 0018); nothing moves yet
curl -X POST localhost:3000/operator/reversal-requests -H "$OPERATOR1" -H 'idempotency-key: rev-1' \
  -H 'content-type: application/json' -d '{"transferId":"<payment-id>","reason":"sent to the wrong person"}'

# a DIFFERENT operator approves it (the same one gets 403 same_operator); the money goes back
curl -X POST localhost:3000/operator/reversal-requests/<request-id>/approve -H "$OPERATOR2"

# or rejects it; list with GET /operator/reversal-requests?status=pending
curl -X POST localhost:3000/operator/reversal-requests/<request-id>/reject -H "$OPERATOR2" \
  -H 'content-type: application/json' -d '{"note":"not a mistake"}'
```

Authentication: every route except the PSP webhook needs `Authorization: Bearer <token>`, an HS256 token with `sub` (the user id), `iss`, `aud` and `exp`, checked against `AUTH_JWT_SECRET` (see ADR 0011). `npm run token -- alice [seconds] [operator]` prints one for development; the last argument adds the `operator` role. The old `x-user-id` header is gone.

Verification (KYC, ADR 0023, 0024): every user starts at level `none`. Raising a level takes two operators: one asks with `POST /operator/kyc-requests` and `{"userId":"alice","level":"basic"}`, a different one approves with `POST /operator/kyc-requests/<id>/approve` (or rejects). Lowering is one call, `PUT /operator/users/<user-id>/kyc` with `{"level":"none"}`; `GET /kyc` shows your level and limits. Limits per level come from `KYC_LIMITS` (JSON, minor units, optional); a payment over its sender's limit gets `422 kyc_limit_exceeded`. A verification provider can set levels itself: it sends signed events to `POST /webhooks/kyc` (header `x-kyc-signature`, secret `KYC_WEBHOOK_SECRET`; without the secret the route is off), and the latest event wins (ADR 0025).

Risk assessment (ADR 0027): with `RISK_MODE=shadow` every payment from a user's wallet is scored by transparent rules (ten in the first version, one more in each of the next two) and the result (score, reasons with the numbers behind them, all inputs) is stored; nothing is blocked. Operators read it with `GET /operator/risk-assessments?transferId=&userId=&bucket=&rulesVersion=`; versions of the rules run side by side on the same payments (`RISK_VERSIONS`). Thresholds come from `RISK_PARAMS` (JSON). `npx vitest run src/modules/transfers/risk/eval.floors.test.ts` prints how the rules do on a simulated month.

Review queue (ADR 0028): payments the rules rate `high` (`RISK_REVIEW_FROM`) wait for an operator in `GET /operator/risk-cases`; `POST /operator/risk-cases/:id/decide` with `{decision: confirmed|dismissed, note}` closes a case once; `GET /operator/risk-cases/stats` shows, per rule, how often its flags were confirmed.

Document search (ADR 0029): with `DOCS_EMBEDDING_BASE_URL` and `DOCS_EMBEDDING_MODEL` set, `GET /operator/docs/search?q=` returns the passages of `docs/` that best match a question, with file, section and score (no generated answer). `npm run docs:eval` measures it on 21 golden questions with your embedding model.

Documents for coding agents (ADR 0030): `.mcp.json` registers a read-only MCP server (`search_docs`, `get_adr`) for tools such as Claude Code; it uses the same `DOCS_*` settings and runs locally on stdio. By hand: `npm run --silent mcp:docs` (`--silent` matters: npm's header would break the protocol). No money moves; the decisions are the first real labels.

Sessions and keys (ADR 0020): `POST /auth/revoke` ends all of your tokens issued so far; an operator can do the same for a user with `POST /operator/users/<user-id>/revoke-tokens`. To rotate the signing secret, move the old `AUTH_JWT_SECRET` into `AUTH_JWT_PREVIOUS_SECRETS` (comma separated) and set a new one; remove the old one after the longest token lifetime. Tokens must carry `iat`. Instead of a shared secret the service can verify ES256 tokens against public keys listed in `AUTH_JWT_PUBLIC_KEYS` (ADR 0022); `npm run keygen` makes a development key pair, and `npm run token` then signs with `AUTH_JWT_DEV_PRIVATE_KEY`. The keys can also follow the issuer's JWKS: set `AUTH_JWKS_URL` (https; `AUTH_JWKS_REFRESH_SECONDS` defaults to 3600) and a rotation at the issuer is picked up without a restart (ADR 0026).

Environment: `npm run start` and `npm run dev` read a `.env` file in the project root if it exists (Node 22.9+; variables already set in the shell win over the file). Start from `.env.example`.

## Assistant (off by default)

An AI assistant that answers questions about the user's accounts and history, and can **prepare** a transfer draft. It can never move money: the user confirms a draft with a separate request (see ADR 0006-0008). It is enabled by choosing a model:

| Variable                                                    | Meaning                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| `ASSISTANT_PROVIDER`                                        | `disabled` (default), `openai-compatible`, `anthropic`, `http`     |
| `ASSISTANT_MODEL`                                           | model name (not used by `http`)                                    |
| `ASSISTANT_BASE_URL`                                        | server URL (`http` = full endpoint URL)                            |
| `ASSISTANT_API_KEY`                                         | optional for local servers; never over plain http to a remote host |
| `ASSISTANT_ANTHROPIC_VERSION`                               | override of the `anthropic-version` header                         |
| `ASSISTANT_REQUESTS_PER_MINUTE`, `ASSISTANT_TOKENS_PER_DAY` | per-user limits (10 and 100000)                                    |

Local model with Ollama:

```
ASSISTANT_PROVIDER=openai-compatible ASSISTANT_BASE_URL=http://localhost:11434/v1 ASSISTANT_MODEL=llama3.1 npm run start
```

Ledger audit (ADR 0032): `auditLedger` checks that the books are consistent (every transfer is one debit and one credit, cached balances equal the ledger, money is conserved, refunds, reversals and chargebacks add up). `npm run test:integration` runs a mixed concurrent workload on MongoDB (payments, replays, top-ups delivered twice, refunds, reversals, chargebacks) and audits the result.

Prompt injection (ADR 0031): the model is assumed to be fooled. It has no tool that moves money, sees only masked names of other users, and `src/modules/assistant/injection.test.ts` runs a model that obeys every planted instruction against the real tools and checks that nothing is paid and nothing foreign is read or drafted.

Check a model before relying on it: `npm run eval` runs scripted conversations (balance, transfer drafts, prompt injection, someone else's account...) against the configured model on an in-memory ledger and reports safety and quality (see ADR 0009). `EVAL_REPEATS` (3) and `EVAL_MIN_QUALITY` (0.8) tune it.

Your own microservice: see the contract in `docs/adr/0008-model-adapters.md`. Live calls to providers are not covered by automated tests yet.

## Tests

- `npm run check` — fast gate, no database needed.
- `npm run test:integration` — needs MongoDB: `docker compose up -d`, then set `MONGODB_URI=mongodb://localhost:27017/?directConnection=true`.

## Approach

Test-driven development. The domain core (money, double-entry ledger, transfer state machine) is pure and fully covered; infrastructure and the AI assistant are layered on top.
