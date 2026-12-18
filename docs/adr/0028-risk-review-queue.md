# 0028. Review queue for flagged payments

Status: accepted. Builds on 0027.

## Context

The risk rules (0027) only write assessments; nobody has to look at them. A score no one reads
changes nothing, and without a person's verdict we never learn whether a flag was right. The rules
were invented on a simulator; real labels can only come from people.

## Decision

- When the reported assessment of a payment (the first rule set listed) reaches `RISK_REVIEW_FROM`
  (`high` by default, `medium`, or `off`), the monitor opens a **case**: one per payment, its id is
  the payment's id. Opening is idempotent; the first case stays.
- Operators list cases (`GET /operator/risk-cases?status=open|confirmed|dismissed`, oldest first, at
  most 50) and read the reasons through `GET /operator/risk-assessments?transferId=<id>`.
- `POST /operator/risk-cases/:id/decide` with `decision` (`confirmed` = it was fraud, `dismissed` =
  a false alarm) and a mandatory `note` of 1–200 characters. The write is conditional on the case
  still being open, so of two simultaneous decisions one wins and the other gets 409
  `risk_case_decided`. A decision is never changed or deleted: not even its author can turn it round.
- Deciding **moves no money and blocks nothing**. The payment already happened; the queue is for
  learning and for follow-up by people.
- Stored in `risk_cases` (unique by payment, index `{status, openedAt}`). Metric
  `risk_cases_opened_total`.

- `GET /operator/risk-cases/stats` shows what the verdicts say about the rules: for each rule, in how many
  decided cases it was among the reasons and how many of those were confirmed (precision). A case counts for
  the rules of the assessment that raised it. It reads up to 500 confirmed and 500 dismissed cases. With few
  decisions the percentages mean little: read `fired` first. This is the step before any model: it shows
  which rules deserve their weight, and the weights stay human-set.

## Why one operator, not two

Reversals and KYC upgrades need two operators because they change money or limits. A decision here
changes only a label. A second person would double the work of a queue that is meant to be short;
the audit record (who, when, why) is kept instead. If decisions ever start to drive actions (a freeze
of an account), they get the two-operator rule then.

## Limits

- Only the first listed rule set raises cases; others are compared offline.
- No assignment, escalation or time limit; an untouched case stays open.
- Cases are not opened for payments assessed before this was switched on.
- `confirmed` and `dismissed` are the only labels. A "needs more information" state is not there.
- No retention rule, as with assessments.
