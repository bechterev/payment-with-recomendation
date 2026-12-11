# payment-with-recomendation

A learning payment service (NestJS + MongoDB) with an AI assistant. Rules and workflow: `CLAUDE.md`.

## Quick start

```
nvm use && npm install
git config core.hooksPath .githooks
npm run check
docker compose up -d   # MongoDB replica set (needed for transactions)
```

## Tests

- `npm run check` — fast gate, no database needed.
- `npm run test:integration` — needs MongoDB: `docker compose up -d`, then set `MONGODB_URI=mongodb://localhost:27017/?directConnection=true`.

## Approach

Test-driven development. The domain core (money, double-entry ledger, transfer state machine) is pure and fully covered; infrastructure and the AI assistant are layered on top.
