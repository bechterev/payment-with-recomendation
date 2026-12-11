---
name: tdd-feature
description: Implement any new feature or bug fix test-first with a mandatory quality gate. Use for every non-trivial code task.
---

1. Clarify requirements and acceptance criteria. If a domain rule is unclear, ask the user.
2. Make a short plan: affected modules, public API, risks.
3. Have `test-writer` (or write yourself) red tests for the criteria, including boundary and property-based cases. Run them and confirm they are red.
4. Minimal implementation until green. Do not widen scope.
5. Refactor while green.
6. `npm run check` must pass completely.
7. Run the `reviewer` agent on the diff and fix blockers/major. For money, webhooks, auth or AI tools also run `security-auditor`.
8. Commit (Conventional Commits). Report what was done, what was verified, what remains.
