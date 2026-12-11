---
name: verify
description: Final check before declaring "done": gate, review, checklist. Use at the end of every task.
---

1. `npm run check` is fully green, with no skipped tests and no disabled lint rules.
2. `git diff` has no debug code, untracked TODOs, commented-out code or secrets.
3. Run the `reviewer` agent (and `security-auditor` for money, webhooks, auth or AI tools); fix blockers and major findings.
4. Compare against the acceptance criteria one by one.
5. In the report state honestly what was verified, what was NOT verified, and residual risks.
