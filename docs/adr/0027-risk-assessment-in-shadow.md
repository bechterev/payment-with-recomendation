# ADR 0027: Risk assessment of payments, in the shadow, stored for review

Status: accepted. First step towards fraud detection; nothing is blocked yet.

## Problem

The limits we have (KYC, hold, rate limits) say what is allowed. They do not say what looks wrong. Before any payment is held or refused for looking suspicious we need to know, on real traffic and without risk to it, what the rules would say, why, and how often they would be right. A rule that stops real payments before that is known costs customers; a rule nobody can explain costs operators.

## Decision

- **Shadow mode.** `RISK_MODE=shadow` (default `off`) looks at every committed payment from a user's wallet and stores an assessment. It reads and writes only its own collection. It changes no payment, no answer, no limit. Top-ups, refunds, reversals and chargebacks are not assessed.
- **After the payment, outside the money transaction.** `TransferService` calls an optional observer once the payment has committed (not for a replay). Whatever the observer throws is dropped: the money has moved, and the caller gets its answer. The monitor itself never throws and counts its outcome in `risk_assessments_total{outcome="low|medium|high|skipped|failed"}`; failures are also logged with their message.
- **Rules, not a model.** Rules `2026-12-v1` are ten rules over features computed from the payer's and recipient's history up to that payment: payments in an hour (`velocity_count`), sent in 24 hours (`velocity_amount`), a large first payment to someone (`new_payee_large`), an amount far above the user's median (`amount_outlier`), top-up followed by most of it sent out (`top_up_cash_out`), many different recipients (`fan_out`) or senders (`fan_in`) in 24 hours, payments just under the per-payment limit (`structuring`), a large payment from a new wallet (`new_wallet_large`), a large sum sent back to its sender (`round_trip`). Each has a fixed weight; the score is their sum, capped at 100; `low` below 30, `medium` from 30, `high` from 60. Features and rules are pure functions: the same input gives the same result, and time is the payment's own, never "now".
- **Thresholds in `RISK_PARAMS`** (JSON, strict, amounts in minor units as strings, one number for every currency; what is missing keeps its default). Weights and the way a score is made are in code under `RULES_VERSION`.
- **Everything is stored, in MongoDB.** One document per payment and rules version (`risk_assessments`, `_id` = `<transferId>:<rulesVersion>`): the score and bucket, every reason with its weight and the numbers that triggered it, **all** the features the rules saw (money as decimal strings), the rules version and a hash of the thresholds. The first assessment of a (payment, version) stays. A new version runs beside the old one on the same payments, so versions can be compared. Features are stored in full because a later model needs them as inputs, and an explanation needs them as evidence; the chargeback that arrives weeks later can be joined to them by `transferId` to get real labels.
- **Operators read it** with `GET /operator/risk-assessments?transferId=&userId=&bucket=&limit=` (operator role, newest first, up to 100, 60 requests a minute).
- **A simulator measures the rules** (`risk/testing/simulator.ts`): a month of 40 ordinary people, two shops and fraud of six kinds, generated from a seed, run through the real transfer service and monitor. `eval.floors.test.ts` prints the table for seed 1 and fails when recall, precision, alert rate or the per-scenario catch rates fall below floors, on three seeds.

## Versions: v2 adds the recipient

A rule set never changes once it has produced assessments; a change is a new version (`RULES_VERSIONS`). `RISK_VERSIONS` (comma separated, default all, newest first) says which to run side by side: each payment gets one assessment per version, from the same features, and the first version listed is the one counted in the metric. `GET /operator/risk-assessments?rulesVersion=` filters.

`2026-12-v2` is v1 plus `new_payee_wallet` (weight 15): the recipient's wallet is younger than `newPayeeWalletHours` (default 72). Alone it stays below the alert threshold; added to an outlier amount, a fan-in or a fan-out it turns a miss into an alert. It was added after reading the v1 table above, which pointed at the recipient as the missing signal; the simulator was not changed for it.

|                           | v1       | v2       |
| ------------------------- | -------- | -------- |
| alert rate                | 4.5%     | 6.1%     |
| precision                 | 76%      | 82%      |
| recall                    | 45%      | 66%      |
| takeover flagged          | 12 of 24 | 21 of 24 |
| mule collecting flagged   | 2 of 16  | 7 of 16  |
| mule passing on flagged   | 2 of 12  | 4 of 12  |
| ordinary payments flagged | 8 of 886 | 8 of 886 |
| shop payments flagged     | 0 of 45  | 0 of 45  |

The same simulated month (seed 1), the same payments, both versions. `eval.floors.test.ts` keeps v1 at what it did and v2 at what it gained, on three seeds, and fails if v2 stops being better than v1 or becomes noisier on ordinary payments. A caution: the simulator invents its mules as young wallets, so the recipient signal is likely to look better here than on real traffic. Whether real mules are young is exactly what the shadow data should tell.

## Versions: v3 adds what the recipient does with the money

`2026-12-v3` is v2 plus `payee_pass_through` (weight 25): in the last 24 hours, before this payment, other wallets paid the recipient at least `passThrough` (default 500.00) and the recipient has already sent on at least `passThroughPercent` (default 60) of it. That is an account money passes through rather than stays in, which is what a mule is. `RISK_PARAMS` keys: `passThrough` (minor units, as a string) and `passThroughPercent`. The evidence stored is the inflow, the amount relayed and the percentage.

Two details, both found in review and both with a test:

- **Only money that came in can be passed on, and only after it came in.** Top-ups from the provider are not inflow (a card is not a sender). The recipient's day is read oldest first with a running balance of what came in; each payment out uses up that balance, and only the used part counts as relayed. So someone who tops up 600.00 and pays 500.00 rent has an inflow of 0, and someone who spends an old balance and is paid afterwards has relayed 0, not 120%. The simulator has an honest scenario for this, `topup_spender` (a top-up above the threshold and a rent payment; salary arriving after the rent): v3 flags exactly as many of those as v2 does, and before the fix it flagged three times as many.
- **The recipient's day is read as a day, not as 100 records.** The history is read page by page (100 per page, at most 5 pages) back to 24 hours before the payment. If the pages run out before the day does (a very busy recipient), the three values are set to zero and `payeeHistoryComplete=false` is stored with the assessment, so the rule cannot fire on a part of a day; it says nothing rather than something wrong. It also no longer matters how late the assessment runs.

The simulator got a scenario for the way station, `mule_relay`: an account that collects from victims in waves and sends 90% of each wave on within two hours. Adding the scenarios made the exam harder for every version: v1 and v2 have no rule for it, so their recall fell (v1 45% to 37.6%, v2 66% to 53.5%) and their floors in `eval.floors.test.ts` were lowered accordingly, with the reason written there. Their rules did not change. Seed 1, the same 1045 payments, all three versions:

|                           | v1       | v2       | v3       |
| ------------------------- | -------- | -------- | -------- |
| alert rate                | 4.9%     | 6.4%     | 6.9%     |
| precision                 | 74.5%    | 80.6%    | 81.9%    |
| recall                    | 37.6%    | 53.5%    | 58.4%    |
| mule relay flagged        | 4 of 24  | 4 of 24  | 9 of 24  |
| mule collecting flagged   | 1 of 16  | 6 of 16  | 6 of 16  |
| ordinary payments flagged | 8 of 886 | 8 of 886 | 8 of 886 |
| top-up and spend flagged  | 2 of 10  | 2 of 10  | 2 of 10  |
| shop payments flagged     | 0 of 45  | 0 of 45  | 0 of 45  |

What it cannot do: the first payments to such an account are paid before it has relayed anything, so they stay ordinary (the first wave and the first payment of each later wave are missed); and an account that relays rarely or in small sums stays under `passThrough`. The threshold of 60 was chosen on the simulator, where 80 caught less and 50 caught the same as 60. It is a starting point for the shadow data to correct. The simulator's mule is, again, built to be caught by exactly this signal; real traffic will say how often it is true.

**Which version counts.** `PRIMARY_RULES_VERSION` is v2: with no `RISK_VERSIONS` set, the metric and the review queue go by v2 (the first version listed is the reported one), and v3 and v1 run beside it in shadow, so a deploy does not move the queue onto rules nobody has checked on real traffic. Make v3 the primary one after the shadow data and the operators' verdicts (rule stats, ADR 0028) have shown it to be better: `RISK_VERSIONS=2026-12-v3,2026-12-v2,2026-12-v1`.

## What the simulation says (rules `2026-12-v1`, seed 1)

| scenario                             | fraud | payments | flagged                                 |
| ------------------------------------ | ----- | -------- | --------------------------------------- |
| normal                               | no    | 886      | 8 (0.9%)                                |
| merchant (many customers in a day)   | no    | 45       | 0                                       |
| big purchase (large, to someone new) | no    | 3        | 3 (always flagged: a known false alarm) |
| card cash-out                        | yes   | 4        | 4                                       |
| round trip                           | yes   | 6        | 6                                       |
| takeover (burst to new accounts)     | yes   | 24       | 12                                      |
| structuring                          | yes   | 15       | 9                                       |
| mule passing money on                | yes   | 12       | 2                                       |
| mule collecting money                | yes   | 16       | 2                                       |

Overall: alert rate 4.5%, precision 76%, recall 45%. The weak spots are real and known: no single weak signal (weights under 30) raises an alert alone, so the first payments of a burst and the many ordinary-looking payments to a mule are mostly missed. What the recipient does with the money afterwards is still not looked at.

## Limits

- **Invented fraud.** The simulator measures that the rules do what we meant, not what criminals do. Real numbers need the shadow mode on real traffic and the chargebacks that come back as labels.
- **No device, IP, location or behaviour data.** Only the ledger. In real systems those are the strongest signals.
- **History window.** The last 200 transfers of the payer; the recipient's last 24 hours up to 500 transfers (past that, the pass-through signal is switched off for that payment and the snapshot says so). A very busy payer sees less than a day; features undercount rather than overcount.
- **Latency.** The assessment runs before the payment's answer is sent (three reads and one write). It is not asynchronous yet; a queue is the way if it ever costs too much. A slow database slows payments while this is on.
- **Gaps.** A failed assessment leaves no record (counted as `failed`); analysis must cope with missing ones.
- **One number for every currency**, as with KYC limits.
- **No retention rule.** Assessments are a financial trace and are kept; the period is a decision for whoever owns the data.
- **Advisory only.** Nothing reads an assessment to decide. Acting on it (a hold, a review queue with the two-operator rule) is a later, separate decision.
