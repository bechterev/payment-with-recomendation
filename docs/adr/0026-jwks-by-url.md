# ADR 0026: ES256 public keys can come from the issuer's JWKS URL

Status: accepted. Extends ADR 0022.

## Problem

With `AUTH_JWT_PUBLIC_KEYS` (ADR 0022) a key rotation at the token issuer needs a change of configuration and a restart here. Issuers publish their keys as a JWKS document (RFC 7517) exactly so that verifiers can follow rotations by themselves. Following a URL brings new risks: the network, a changed or broken document, and an attacker who makes us ask again and again.

## Decision

- `AUTH_JWKS_URL` names the document. It must be `https`, or `http` for `localhost`, `127.0.0.1` or `[::1]` (development); credentials in the URL and other schemes are refused at start-up. `AUTH_JWKS_REFRESH_SECONDS` (60 to 86400, default 3600) sets how often it is read again. One of `AUTH_JWT_SECRET`, `AUTH_JWT_PUBLIC_KEYS` or `AUTH_JWKS_URL` is required; they may be combined, the keys of the environment are tried together with the published ones.
- **What is accepted.** Only `kty: EC`, `crv: P-256` keys with a valid `kid`, and `use: sig` / `alg: ES256` when those are stated. Other entries (RSA, other curves, encryption keys) are skipped, so an issuer that publishes several kinds does not break us. An entry that carries a private part (`d`) is skipped: a leaking document is not trusted. A repeated `kid` keeps its first key; at most 20 keys are read. A document with no usable key counts as a failed refresh.
- **When keys are read.** At start-up (in the background, so a wrong URL shows in the log at once), when the cache is older than the refresh period, and when an ES256 token names a `kid` the cache does not have (a rotation is picked up at the first login with the new key). HS256 tokens and tokens without a valid ES256 header never cause a request.
- **Bounded load.** At most one request in flight and at most one attempt a minute, whatever the tokens say: random `kid`s cannot be used to hammer the issuer. One GET, no redirects, 5 s timeout, 64 KiB limit; only a 200 answer is read.
- **Failing safe.** A failed refresh keeps the keys we have and logs a warning with a fixed reason (never the URL or the network error text). Keys that could not be refreshed for 24 refresh periods (a day by default) are no longer used: tokens are then refused rather than trusted on very old keys.
- The token still never brings its own key or URL: the `kid` only selects among keys that came from our configuration or from the configured URL.

## Limits

- **A removed key keeps working for up to one refresh period** (an hour by default), and longer while the issuer is unreachable (up to a day). For an urgent compromise use token revocation (ADR 0020) and shorten the period.
- The transport is trusted as far as TLS is: whoever controls the URL's server controls who can sign in. No pinning.
- Keys are held in memory per process; each instance fetches for itself.
- Time uses our clock (also for the refresh decisions); a large drift only shifts when refreshes happen.
