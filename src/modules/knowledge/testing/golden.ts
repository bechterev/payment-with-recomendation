import type { GoldenQuestion } from '../eval.js';

/**
 * Questions an operator might ask, and the ADR that answers each. Written from the ADRs' purpose, not from
 * their wording, so that the embedding model has to do the work. Add a question whenever search fails an operator.
 */
export const GOLDEN: readonly GoldenQuestion[] = [
  {
    question: 'Why do two operators have to approve a reversal?',
    sources: ['adr/0018-two-operator-reversals.md'],
  },
  {
    question: 'Can I undo a payment that was already made?',
    sources: ['adr/0012-refunds-and-reversals.md', '0018-two-operator-reversals.md'],
  },
  {
    question: 'What happens to the money when a card payment is disputed?',
    sources: ['adr/0016-chargebacks.md'],
  },
  {
    question: 'Why is a top-up not spendable right away?',
    sources: ['adr/0017-funds-hold.md', '0019-hold-allowance.md'],
  },
  {
    question: 'What does the hold allowance setting change?',
    sources: ['adr/0019-hold-allowance.md'],
  },
  {
    question: 'How is the check of the recipient name before a payment done?',
    sources: ['adr/0014-confirmation-of-payee.md'],
  },
  {
    question: 'How many requests per minute may a user make?',
    sources: ['adr/0015-rate-limiting.md'],
  },
  {
    question: 'How do I rotate the signing key without logging everyone out?',
    sources: ['adr/0020-key-rotation-and-token-revocation.md'],
  },
  {
    question: 'How are tokens signed with a public and private key pair?',
    sources: ['adr/0022-asymmetric-jwt.md'],
  },
  {
    question: 'Where do public keys come from by URL and how often are they refreshed?',
    sources: ['adr/0026-jwks-by-url.md'],
  },
  {
    question: 'What are the transfer limits of a user who has not been verified?',
    sources: ['adr/0023-kyc-levels-and-limits.md'],
  },
  {
    question: 'Who may raise a customer to a higher verification level?',
    sources: ['adr/0024-two-operator-kyc-upgrades.md'],
  },
  {
    question: 'What if the identity verification provider tells us a result late or twice?',
    sources: ['adr/0025-kyc-provider-webhook.md'],
  },
  {
    question: 'How does the system decide a payment looks like fraud?',
    sources: ['adr/0027-risk-assessment-in-shadow.md'],
  },
  {
    question: 'What does an operator do with a flagged payment?',
    sources: ['adr/0028-risk-review-queue.md'],
  },
  {
    question: 'How does the payment provider tell us a top-up arrived and how do we trust it?',
    sources: ['adr/0004-psp-webhook-topups.md'],
  },
  {
    question: 'Why do users share a short number instead of an internal id?',
    sources: ['adr/0010-public-account-numbers.md'],
  },
  {
    question: 'How do I find all log lines of one request?',
    sources: ['adr/0021-request-id-in-all-logs.md'],
  },
  {
    question: 'How is the AI assistant tested against a real model?',
    sources: ['adr/0009-assistant-evals.md'],
  },
  { question: 'What recipe do you use to bake sourdough bread?', sources: [] },
  { question: 'Who won the football world cup?', sources: [] },
];
