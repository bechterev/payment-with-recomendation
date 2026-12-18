# ADR 0011: Bearer-token authentication

Status: accepted. Replaces the `x-user-id` stand-in from ADR 0002.

## Problem

Until now anyone could act as any user by sending `x-user-id: alice`. Every ownership check in the service (accounts, history, transfers, the assistant, drafts) was only as strong as that header.

## Decision

- Protected routes require `Authorization: Bearer <JWT>`. `AuthGuard` asks an injected `Authenticator` for the user id; business code gets it only through `@CurrentUserId()`.
- The token is HS256 and is checked in `src/shared/auth/jwt.ts`: fixed algorithm (no `alg` negotiation, so no `none`), signature compared in constant time, mandatory `exp`, `iss` and `aud` that match our configuration, optional `nbf`, `sub` must be a plain user id and never `system:*` (the internal id of the payment provider). Any problem gives the same plain 401, with no hint about the reason.
- Settings: `AUTH_JWT_SECRET` (required, at least 32 characters), `AUTH_JWT_ISSUER` and `AUTH_JWT_AUDIENCE` (default `payment-ai`). The service refuses to start without the secret.
- The PSP webhook keeps its own HMAC signature and no user token.
- Tests of business routes use a header-based authenticator that exists only under `shared/http/testing/` and is wired only by test modules; `bearer-auth.test.ts` runs the real routes behind the real check.
- `npm run token -- alice [seconds]` prints a development token; it stands in for a login service.

## Consequences and limits

- A shared secret means anyone who can verify can also mint. That is acceptable while one service both issues and checks tokens; with a separate identity provider switch to asymmetric keys (RS256 or ES256) and a maintained library such as `jose`, with key rotation (`kid`). Rotation of the shared secret and revocation are in ADR 0020; asymmetric keys are in ADR 0022. The small verifier here is deliberately strict but is not a general JWT library.
- No refresh. Revocation (logout) came with ADR 0020; keep lifetimes short anyway.
- Existing deployments must set `AUTH_JWT_SECRET` before upgrading; `.env.example` should list it.
- Rate limiting of failed attempts and audit logging of refusals are not done.
