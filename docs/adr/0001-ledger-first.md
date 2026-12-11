# ADR 0001: Payment core first, AI second

Status: accepted.

The domain (money, ledger entries, transfer state machine) is pure functions with no Nest or Mongo dependency, covered by property-based tests.
Repositories and controllers are added afterwards. The AI assistant gets read-only tools; transfers are a draft plus a user confirmation.
