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

# open wallets (idempotent: one wallet per owner and currency)
curl -X POST localhost:3000/accounts -H 'x-user-id: alice' -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl -X POST localhost:3000/accounts -H 'x-user-id: bob'   -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl localhost:3000/accounts -H 'x-user-id: alice'          # list own accounts and balances

# move money (use the account ids returned above)
curl -X POST localhost:3000/transfers \
  -H 'x-user-id: alice' -H 'idempotency-key: demo-1' -H 'content-type: application/json' \
  -d '{"fromAccountId":"<alice-id>","toAccountId":"<bob-id>","amount":{"value":"100","currency":"EUR"}}'
```

New wallets start empty and there is no top-up endpoint yet (it arrives with the payment-provider webhook).
For local experiments only, give a wallet a starting balance in `mongosh` (this bypasses the ledger, so
balances will no longer reconcile with ledger entries): `db.accounts.updateOne({_id: "<id>"}, {$set: {balance: NumberLong(10000)}})`.
`x-user-id` is a learning stand-in for real auth (see ADR 0002).

## Tests

- `npm run check` — fast gate, no database needed.
- `npm run test:integration` — needs MongoDB: `docker compose up -d`, then set `MONGODB_URI=mongodb://localhost:27017/?directConnection=true`.

## Approach

Test-driven development. The domain core (money, double-entry ledger, transfer state machine) is pure and fully covered; infrastructure and the AI assistant are layered on top.
