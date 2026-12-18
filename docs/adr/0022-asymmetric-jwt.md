# ADR 0022: Asymmetric tokens (ES256)

Status: accepted. Extends ADR 0011 and 0020.

## Problem

With a shared HS256 secret, anyone who can verify a token can also make one. That is fine while one service issues and checks tokens, but a real identity provider must hold the signing key alone, and this service must hold nothing it could abuse.

## Decision

- The service verifies ES256 tokens (ECDSA, P-256, SHA-256) with **public keys** from `AUTH_JWT_PUBLIC_KEYS`: `kid:base64,kid:base64`, each a base64 SPKI DER key (at most five, `kid` of 1-32 of `A-Za-z0-9._-`, no duplicates). The private key never reaches the service.
- The token header must carry a `kid` that is in the list. The token cannot bring its own key. Rotation: list the new and the old public key together, switch the provider to the new one, drop the old one after the longest token lifetime.
- **The algorithm is tied to the kind of key, not chosen by the token.** `HS256` is checked only against the shared secrets, `ES256` only against the public keys. So a public key (which is not secret) cannot be used as an HMAC secret to forge a token, and an HMAC value cannot pass as an ECDSA signature. Any other `alg`, including `none`, is refused. Signatures must be the raw 64-byte form of JWS (not DER).
- `AUTH_JWT_SECRET` is now optional: one of it and `AUTH_JWT_PUBLIC_KEYS` must be set, both may be (to let old HS256 tokens finish). With no secret, no HS256 token is accepted, also not one made with an empty key. `AUTH_JWT_PREVIOUS_SECRETS` needs a current secret.
- All other checks are the same for both algorithms: `exp`, `iat`, `iss`, `aud`, `sub`, roles, and revocation (ADR 0020).
- Only P-256 keys are accepted, checked when the configuration is read; a bad key stops the start-up with a message that does not print the key.
- For development, `npm run keygen -- [kid]` prints a key pair as environment lines; `npm run token` signs with `AUTH_JWT_DEV_PRIVATE_KEY` when it is set (the private key belongs to your untracked `.env` only).

## Consequences and limits

- Keys are static configuration: changing them needs a restart. A JWKS endpoint of the identity provider with caching is the next step and was not chosen here (it needs a network client, a cache and a rule for when the provider is down).
- Only ES256. RS256 or EdDSA would be added the same way, each with its own key type.
- Production private keys must come from the identity provider or a key store, not from `keygen`.
