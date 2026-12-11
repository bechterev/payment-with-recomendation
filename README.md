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
npm run dev            # or: npm run build && npm start
curl -X POST localhost:3000/transfers \
  -H 'x-user-id: alice' -H 'idempotency-key: demo-1' -H 'content-type: application/json' \
  -d '{"fromAccountId":"acc-alice","toAccountId":"acc-bob","amount":{"value":"100","currency":"EUR"}}'
```

Accounts must exist first (no account endpoints yet): insert them in the `accounts` collection. `x-user-id` is a learning stand-in for real auth (see ADR 0002).

## Tests

- `npm run check` — fast gate, no database needed.
- `npm run test:integration` — needs MongoDB: `docker compose up -d`, then set `MONGODB_URI=mongodb://localhost:27017/?directConnection=true`.

## Approach

Test-driven development. The domain core (money, double-entry ledger, transfer state machine) is pure and fully covered; infrastructure and the AI assistant are layered on top.
