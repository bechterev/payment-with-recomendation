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
npm run dev            # or: npm run build && npm start

# open wallets (idempotent: one wallet per owner and currency)
curl -X POST localhost:3000/accounts -H 'x-user-id: alice' -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl -X POST localhost:3000/accounts -H 'x-user-id: bob'   -H 'content-type: application/json' -d '{"currency":"EUR"}'
curl localhost:3000/accounts -H 'x-user-id: alice'          # list own accounts and balances
curl 'localhost:3000/accounts/<alice-id>/history?limit=20' -H 'x-user-id: alice'   # newest first; pass nextCursor as ?cursor= for older pages

# move money (use the account ids returned above)
curl -X POST localhost:3000/transfers \
  -H 'x-user-id: alice' -H 'idempotency-key: demo-1' -H 'content-type: application/json' \
  -d '{"fromAccountId":"<alice-id>","toAccountId":"<bob-id>","amount":{"value":"100","currency":"EUR"}}'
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

`x-user-id` is a learning stand-in for real auth (see ADR 0002).

## Tests

- `npm run check` — fast gate, no database needed.
- `npm run test:integration` — needs MongoDB: `docker compose up -d`, then set `MONGODB_URI=mongodb://localhost:27017/?directConnection=true`.

## Approach

Test-driven development. The domain core (money, double-entry ledger, transfer state machine) is pure and fully covered; infrastructure and the AI assistant are layered on top.
