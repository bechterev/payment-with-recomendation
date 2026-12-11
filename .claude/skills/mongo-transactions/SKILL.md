---
name: mongo-transactions
description: MongoDB rules for payments: transactions, concerns, indexes, idempotency. Use for any code that writes to the database.
---

- Transactions work only on a replica set (locally `docker compose up -d`). Every operation inside `session.withTransaction(...)` must receive `{ session }`; a forgotten `session` is a bug (the operation runs outside the transaction).
- `writeConcern: { w: 'majority' }`, `readConcern: 'snapshot'` inside transactions; `withTransaction` may retry the callback, so it must be idempotent with no side effects outside the database.
- Idempotency: an `idempotency_keys` collection with a unique index; key + request body hash; a repeat returns the stored response, a different body with the same key is a 409.
- Amounts: BSON Long/int64 (`useBigInt64: true` in the driver), never double or string.
- Input goes through zod; never pass a request object into a filter as is (NoSQL injection via `$` operators).
- Indexes are created in initialisation code and covered by an integration test; integration tests run on a real MongoDB (testcontainers), no mocked driver.
- Evolve the schema backwards-compatibly; `ledger_entries` is insert-only.
