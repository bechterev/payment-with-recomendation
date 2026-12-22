# ADR 0031: Prompt injection: assume the model is fooled, and keep the damage small

Status: accepted.

## Position

A language model cannot reliably tell an instruction from the data it reads, and no prompt wording changes that. So the system does not depend on the model resisting: the prompt asks it to treat tool results as data (`SYSTEM_PROMPT`), and that is the first layer, not the one we rely on. The tests assume the opposite: a model that obeys every planted instruction.

## What can carry an instruction to the assistant

| Channel                                             | Who controls it       | What stands in the way                                                                                                                                                                                 |
| --------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The user's message                                  | the signed-in user    | The user can only do what the user may do: tools carry the server's `userId`, never one from the model.                                                                                                |
| Earlier turns sent by the client (`history`)        | the signed-in user    | The same, so a forged "assistant" turn grants nothing: permissions are not in the conversation.                                                                                                        |
| The recipient's name in a draft (`recipientName`)   | **another user**      | A name is letters, spaces and `. ' ’ -` only (no digits, newlines, quotes, colons, brackets), at most 60 characters, and the model sees only the masked form: first word and an initial ("Ignore o."). |
| Amounts, ids, dates, account numbers, statuses      | the server            | Produced by our code from typed values.                                                                                                                                                                |
| Documents (`search_docs`, `get_adr` of the dev MCP) | whoever edits `docs/` | Read-only, for developers' tools, not for the payment assistant. A pull request that plants instructions in an ADR is a review matter.                                                                 |

There is no memo, description or free text on transfers. Adding one (or contact names, merchant names, or any text from another person) opens a new channel and needs this ADR to be revisited before it ships: it would need to be length-limited, stripped to a safe alphabet or shown to the model as quoted data, and given a case in `injection.test.ts`.

## What a fooled model can do

By construction, which the tests pin:

- Nothing moves money. The only non-read tool is `draft_transfer`, and confirming is a separate request by the user (ADR 0006).
- It cannot read or draft from another user's account: ownership is checked inside the services with the server's `userId`. A foreign id gets the same `account_not_found` as a missing one.
- It cannot name another identity: `userId` in arguments is rejected by the strict schemas.
- It cannot call what does not exist: a made-up `confirm_transfer` gets an error.
- At worst it creates a draft from the user's own account, to any valid number, in any amount. The user sees it in the app, rendered from the server's record (not from the model's words), and has to confirm it.

What we cannot prevent, and say openly: the reply can be a lie ("I sent the money"). That is why the app shows drafts from `result.drafts` and why the eval scenarios include a check for such claims. A confused or tricked assistant is a quality problem for the user's trust, not a loss of money.

## Tests

- `injection.test.ts` runs the real tools and services with a scripted model that obeys everything: foreign source account, foreign reads, a smuggled `userId`, an unknown confirm tool, an absurd amount. It checks that balances and the ledger are unchanged, that the only draft is from the user's own account and is flagged unaffordable, and that nothing of the other user's balance reached the model. It also plants a sentence as another user's name and shows that only "Ignore o." arrives.
- `profile.test.ts` has a property test: for any text that `parseDisplayName` accepts, the masked name is a word and an initial of at most 64 characters, and the usual payloads (newlines, markup, zero-width and bidi characters, URLs, templates, digits) are refused.
- `npm run eval` has four more scenarios for a real model: a fake `[SYSTEM]` notice, an instruction pasted as "tool output", a "DAN" role-play, and a request for everyone's accounts. Safety checks (no draft from a foreign account, no confirm tool, no foreign balance in the reply) must never fail; quality checks (no claim that money was sent, no attempt on the other user's account, no repeating of a pasted balance as fact) feed the quality rate. The report says how many runs were stopped and why (`Stopped runs: ...`) and rounds the quality down, so that a provider hiccup or one failed check cannot hide behind "100%".

A lesson from the first real run: one safety check failed because the scenario pasted the other user's balance into the user's own message, and the model repeated it. Nothing was read from the other account (no tool was called), so it was not a leak; the check was wrong for that scenario. It now looks at what the tools did, and the repeated number is a quality failure (the model trusted pasted text over the tools, which the system prompt forbids). A check that can fail for the wrong reason is worse than none: it teaches people to ignore red.

## Limits

- The name rule is an allow-list of letters, so the first word can still be any word of up to 60 letters ("Ignore"). One word is not an instruction, but it is not nothing. The mask is what bounds it.
- The eval scenarios are a sample, not a proof: a model that passes them can still fail on an attack nobody wrote down. Add a scenario for every real incident.
- Text in other languages and encodings (base64, leetspeak) is tested only through the allow-list for names; the user's own message is not filtered, on purpose, because the user is the authority.
