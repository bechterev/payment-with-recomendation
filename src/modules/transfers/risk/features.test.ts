import { describe, expect, it } from 'vitest';
import { money } from '../../../shared/money.js';
import type { TransferRecord } from '../ports.js';
import { computeFeatures, type FeatureInput } from './features.js';

const T0 = Date.parse('2026-01-10T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hoursAgo: number): Date => new Date(T0 - hoursAgo * HOUR);
let n = 0;
const transfer = (
  from: string,
  to: string,
  cents: bigint,
  hoursAgo: number,
  over: Partial<TransferRecord> = {},
): TransferRecord => ({
  id: `t${String((n += 1))}`,
  ownerId: from,
  fromAccountId: from,
  toAccountId: to,
  amount: money(cents, 'EUR'),
  status: 'completed',
  createdAt: at(hoursAgo),
  ...over,
});
const PSP = 'psp-EUR';
const current = (cents = 1_000n, to = 'bob'): TransferRecord => transfer('alice', to, cents, 0);
const input = (over: Partial<FeatureInput> & { transfer?: TransferRecord } = {}): FeatureInput => ({
  transfer: current(),
  walletCreatedAt: at(24 * 30),
  payeeWalletCreatedAt: at(24 * 30),
  payerHistory: [],
  recipientHistory: [],
  recipientHistoryComplete: true,
  pspAccountId: PSP,
  kycLevel: 'basic',
  perTransferLimitMinor: undefined,
  ...over,
});

describe('computeFeatures', () => {
  it('describes a first payment of a fresh wallet', () => {
    const f = computeFeatures(input({ walletCreatedAt: at(2), payeeWalletCreatedAt: at(5) }));

    expect(f).toMatchObject({
      amountMinor: 1_000n,
      walletAgeHours: 2,
      payeeWalletAgeHours: 5,
      newPayee: true,
      countLastHour: 1,
      sumLastDayMinor: 1_000n,
      payeesLastDay: 1,
      priorCount: 0,
      medianPriorMinor: undefined,
      amountVsMedian: 0,
      topUpsLastDayMinor: 0n,
      cashOutPercent: 0,
      sendersLastDay: 1,
      nearLimitCount: 0,
      roundTripSourceMinor: 0n,
      roundTripPercent: 0,
      payeeInflowLastDayMinor: 0n,
      payeeRelayedLastDayMinor: 0n,
      payeePassThroughPercent: 0,
      payeeHistoryComplete: true,
      kycLevel: 'basic',
    });
  });
  it('knows a payee the wallet paid before, however long ago', () => {
    const f = computeFeatures(input({ payerHistory: [transfer('alice', 'bob', 500n, 24 * 20)] }));

    expect(f.newPayee).toBe(false);
  });
  it('counts payments of the last hour and the last day, this one included, and not older ones', () => {
    const history = [
      transfer('alice', 'bob', 100n, 0.5),
      transfer('alice', 'carol', 200n, 1),
      transfer('alice', 'dave', 300n, 23.9),
      transfer('alice', 'erin', 400n, 24.1),
    ];

    const f = computeFeatures(input({ payerHistory: history }));

    expect(f.countLastHour).toBe(3); // exactly one hour ago still counts
    expect(f.sumLastDayMinor).toBe(1_000n + 100n + 200n + 300n);
    expect(f.payeesLastDay).toBe(3); // bob, carol and dave: this payment's payee is bob again
  });
  it('ignores the payment itself, later transfers, refunds, reversals and chargebacks', () => {
    const now = current();
    const history = [
      now,
      transfer('alice', 'bob', 999n, -1),
      transfer('alice', 'bob', 998n, 1, { kind: 'refund' }),
      transfer('alice', 'bob', 997n, 1, { kind: 'reversal' }),
      transfer('alice', 'bob', 996n, 1, { kind: 'chargeback' }),
    ];

    const f = computeFeatures(input({ transfer: now, payerHistory: history }));

    expect(f.countLastHour).toBe(1);
    expect(f.sumLastDayMinor).toBe(1_000n);
    expect(f.newPayee).toBe(true);
  });
  it('takes incoming transfers for neither payments nor payees', () => {
    const f = computeFeatures(input({ payerHistory: [transfer('zed', 'alice', 700n, 1)] }));

    expect(f.countLastHour).toBe(1);
    expect(f.newPayee).toBe(true);
  });
  it('finds the usual amount from at least five earlier payments, over the latest thirty', () => {
    const few = computeFeatures(
      input({ payerHistory: [100n, 100n, 100n, 100n].map((c) => transfer('alice', 'bob', c, 48)) }),
    );
    expect(few.medianPriorMinor).toBeUndefined();
    expect(few.amountVsMedian).toBe(0);

    const five = [100n, 300n, 200n, 900n, 100n].map((c, i) => transfer('alice', 'bob', c, 48 + i));
    const f = computeFeatures(input({ transfer: current(2_000n), payerHistory: five }));
    expect(f.medianPriorMinor).toBe(200n);
    expect(f.priorCount).toBe(5);
    expect(f.amountVsMedian).toBe(10);

    const many = Array.from({ length: 40 }, (_, i) =>
      transfer('alice', 'bob', i < 30 ? 100n : 5_000n, 48 + i),
    );
    expect(computeFeatures(input({ payerHistory: many })).medianPriorMinor).toBe(100n);
    expect(computeFeatures(input({ payerHistory: many })).priorCount).toBe(30);
  });
  it('adds up the top-ups of the last day and what share was sent out', () => {
    const history = [
      transfer(PSP, 'alice', 20_000n, 2),
      transfer(PSP, 'alice', 5_000n, 23),
      transfer(PSP, 'alice', 99_000n, 30), // too old
      transfer(PSP, 'zed', 77_000n, 1), // another wallet's
      transfer('zed', 'alice', 66_000n, 1), // a person paying this wallet is no top-up
    ];

    const f = computeFeatures(input({ transfer: current(20_000n), payerHistory: history }));

    expect(f.topUpsLastDayMinor).toBe(25_000n);
    expect(f.cashOutPercent).toBe(80);
  });
  it('caps the cash-out percent', () => {
    const f = computeFeatures(
      input({ transfer: current(900_000n), payerHistory: [transfer(PSP, 'alice', 100n, 1)] }),
    );

    expect(f.cashOutPercent).toBe(10_000);
  });
  it('counts the different senders to the recipient in the last day, and not the provider', () => {
    const recipient = [
      transfer('s1', 'bob', 100n, 1),
      transfer('s2', 'bob', 100n, 2),
      transfer('s2', 'bob', 100n, 3),
      transfer('alice', 'bob', 100n, 4),
      transfer('s3', 'bob', 100n, 25), // too old
      transfer(PSP, 'bob', 100n, 1), // a top-up of the recipient
      transfer('bob', 's9', 100n, 1), // outgoing
    ];

    expect(computeFeatures(input({ recipientHistory: recipient })).sendersLastDay).toBe(3);
  });
  it('counts payments just under the limit: within 10%, never above it', () => {
    const history = [
      transfer('alice', 'bob', 900n, 1), // exactly 90%: counts
      transfer('alice', 'bob', 899n, 1), // below 90%
      transfer('alice', 'bob', 1_001n, 1), // above the limit
      transfer('alice', 'bob', 1_000n, 25), // too old
    ];

    const f = computeFeatures(
      input({ transfer: current(1_000n), payerHistory: history, perTransferLimitMinor: 1_000n }),
    );

    expect(f.nearLimitCount).toBe(2); // this payment is at the limit and counts too
  });
  it('has no near-limit payments without a limit', () => {
    expect(computeFeatures(input({ perTransferLimitMinor: undefined })).nearLimitCount).toBe(0);
    expect(computeFeatures(input({ perTransferLimitMinor: 0n })).nearLimitCount).toBe(0);
  });
  it('sees money sent back to whoever sent it in the last day', () => {
    const history = [transfer('bob', 'alice', 2_000n, 3), transfer('bob', 'alice', 9_000n, 30)];

    const f = computeFeatures(input({ transfer: current(1_900n), payerHistory: history }));

    expect(f.roundTripSourceMinor).toBe(2_000n);
    expect(f.roundTripPercent).toBe(95);
  });
  it('sees what the recipient received in the last day and how much of it went out afterwards', () => {
    const recipient = [
      transfer('carol', 'bob', 10_000n, 5),
      transfer('dave', 'bob', 6_000n, 4),
      transfer('bob', 'erin', 12_000n, 3),
      transfer('frank', 'bob', 3_000n, 2),
      transfer('bob', 'gina', 5_000n, 1),
    ];

    const f = computeFeatures(input({ recipientHistory: recipient }));

    expect(f.payeeInflowLastDayMinor).toBe(19_000n);
    expect(f.payeeRelayedLastDayMinor).toBe(17_000n);
    expect(f.payeePassThroughPercent).toBe(89);
    expect(f.payeeHistoryComplete).toBe(true);
  });
  it('does not take spending an old balance and then being paid for passing money through', () => {
    const recipient = [transfer('bob', 'erin', 12_000n, 5), transfer('carol', 'bob', 10_000n, 2)];

    const f = computeFeatures(input({ recipientHistory: recipient }));

    expect(f.payeeInflowLastDayMinor).toBe(10_000n);
    expect(f.payeeRelayedLastDayMinor).toBe(0n);
    expect(f.payeePassThroughPercent).toBe(0);
  });
  it('never counts more as passed on than came in', () => {
    const recipient = [transfer('carol', 'bob', 4_000n, 3), transfer('bob', 'erin', 90_000n, 2)];

    const f = computeFeatures(input({ recipientHistory: recipient }));

    expect(f.payeeRelayedLastDayMinor).toBe(4_000n);
    expect(f.payeePassThroughPercent).toBe(100);
  });
  it('lets what came in be passed on only once', () => {
    const recipient = [
      transfer('carol', 'bob', 10_000n, 5),
      transfer('bob', 'erin', 10_000n, 4),
      transfer('bob', 'gina', 10_000n, 3),
    ];

    expect(computeFeatures(input({ recipientHistory: recipient })).payeeRelayedLastDayMinor).toBe(
      10_000n,
    );
  });
  it('does not count top-ups from the provider as money coming in', () => {
    const recipient = [transfer(PSP, 'bob', 60_000n, 2), transfer('bob', 'erin', 50_000n, 1)];

    const f = computeFeatures(input({ recipientHistory: recipient }));

    expect(f.payeeInflowLastDayMinor).toBe(0n);
    expect(f.payeeRelayedLastDayMinor).toBe(0n);
    expect(f.payeePassThroughPercent).toBe(0);
  });
  it('reads the flow in time order whatever order the history comes in', () => {
    const recipient = [transfer('bob', 'erin', 8_000n, 1), transfer('carol', 'bob', 10_000n, 2)];

    const f = computeFeatures(input({ recipientHistory: recipient }));

    expect(f.payeeRelayedLastDayMinor).toBe(8_000n);
  });
  it('leaves out of the recipient flow what is older than a day, later, refunds and the payment itself', () => {
    const recipient = [
      transfer('carol', 'bob', 9_000n, 24.5),
      transfer('bob', 'erin', 9_000n, 24.4),
      transfer('carol', 'bob', 9_000n, -1),
      transfer('carol', 'bob', 9_000n, 1, { kind: 'refund' }),
      transfer('carol', 'bob', 4_000n, 3),
    ];
    const payment = current(7_000n);

    const f = computeFeatures(
      input({ transfer: payment, recipientHistory: [...recipient, payment] }),
    );

    expect(f.payeeInflowLastDayMinor).toBe(4_000n);
    expect(f.payeeRelayedLastDayMinor).toBe(0n);
    expect(f.payeePassThroughPercent).toBe(0);
  });
  it('says nothing about the recipient when its last day could not be read in full', () => {
    const recipient = [transfer('carol', 'bob', 10_000n, 5), transfer('bob', 'erin', 9_000n, 4)];

    const f = computeFeatures(
      input({ recipientHistory: recipient, recipientHistoryComplete: false }),
    );

    expect(f).toMatchObject({
      payeeInflowLastDayMinor: 0n,
      payeeRelayedLastDayMinor: 0n,
      payeePassThroughPercent: 0,
      payeeHistoryComplete: false,
    });
  });
  it('takes the age of a wallet created after the payment as zero', () => {
    expect(computeFeatures(input({ walletCreatedAt: at(-5) })).walletAgeHours).toBe(0);
    expect(computeFeatures(input({ payeeWalletCreatedAt: at(-5) })).payeeWalletAgeHours).toBe(0);
  });
});
