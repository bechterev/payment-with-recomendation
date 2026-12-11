# ADR 0002: HTTP layer on NestJS 12

Status: accepted.

- **ESM + explicit injection.** The project is native ESM (NestJS 12 packages are ESM). Constructors use explicit `@Inject(Token)`; `emitDecoratorMetadata` stays off because vitest/tsx (esbuild) do not emit it.
- **Validation.** zod schemas are passed to `@Body({ schema })` and enforced by the global `StandardSchemaValidationPipe`. There is no schema option for `@Headers`, so `Idempotency-Key` is validated by hand in the controller.
- **Money on the wire.** Amounts are strings of minor units (`{"value": "100", "currency": "EUR"}`); JSON numbers cannot carry int64 safely. Strict objects reject unknown fields.
- **Identity.** `ownerId` comes only from the auth guard via `@CurrentUserId()`, never from the body. The current `FakeAuthGuard` trusts an `x-user-id` header and is a learning stand-in that must be replaced by real authentication.
- **Errors.** Domain errors map to stable codes (`404 account_not_found`, `409 idempotency_conflict`, `422 insufficient_funds | currency_mismatch | invalid_amount | invalid_transfer`). Unknown errors stay a plain 500 with no details.
- **Idempotent replay.** First success is `201`; a replay of the same request is `200` with `Idempotent-Replayed: true`.
