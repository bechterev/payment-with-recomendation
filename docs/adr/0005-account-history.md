# ADR 0005: Account history is a keyset-paginated view over transfers

Status: accepted.

- **Source.** `GET /accounts/:id/history` reads the `transfers` collection (transfers where the account is sender or receiver). PSP top-ups are transfers too, so they appear as incoming items with no special case. The ledger entries stay the accounting source of truth; they are not exposed because they carry no timestamp and a transfer is the unit users understand.
- **Pagination.** Keyset, not offset: order is `(createdAt desc, id desc)`, the cursor is the last item's `(createdAt, id)`, and the next page is "strictly older than the cursor". The id tiebreaker keeps pages stable when several transfers share a millisecond, and new transfers arriving while paging do not shift pages. The service asks for `limit + 1` rows; the extra row is how it knows another page exists (no count query).
- **Cursor.** Opaque base64url of `<createdAt ms>.<id>`, decoded strictly: anything that is not exactly what the server would have produced is `400`. It contains no secret and grants no access; ownership is checked on every request.
- **Access.** Own accounts only; foreign and unknown accounts both return `404 account_not_found`. Items show direction (`in`/`out`) and the counterparty account id, never any owner id.
- **Indexes.** `(fromAccountId, createdAt desc, _id desc)` and `(toAccountId, createdAt desc, _id desc)`, one per side of the `$or`.
- **Limits.** `limit` 1..100 (default 20); unknown query parameters are rejected.
