import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { money } from '../../shared/money.js';
import {
  assertCanDebit,
  balanceOf,
  buildTransferEntries,
  InsufficientFundsError,
  LedgerError,
  type LedgerEntry,
} from './entry.js';

const eur = (n: bigint): ReturnType<typeof money> => money(n, 'EUR');
const accounts = ['a', 'b', 'c', 'ext'] as const;
const transferArb = fc.record({
  from: fc.constantFrom(...accounts),
  to: fc.constantFrom(...accounts),
  amount: fc.bigInt({ min: 1n, max: 10n ** 9n }),
});

describe('buildTransferEntries', () => {
  it('produces a debit and a credit of the same amount', () => {
    const [d, c] = buildTransferEntries('t1', 'a', 'b', eur(500n));
    expect(d).toMatchObject({ accountId: 'a', direction: 'debit', amount: eur(500n) });
    expect(c).toMatchObject({ accountId: 'b', direction: 'credit', amount: eur(500n) });
  });
  it('rejects zero amount and self-transfer', () => {
    expect(() => buildTransferEntries('t', 'a', 'b', eur(0n))).toThrow(LedgerError);
    expect(() => buildTransferEntries('t', 'a', 'a', eur(1n))).toThrow(LedgerError);
  });
  it('conserves money: balances of all accounts always sum to zero', () => {
    fc.assert(
      fc.property(fc.array(transferArb, { maxLength: 60 }), (transfers) => {
        const entries: LedgerEntry[] = [];
        transfers.forEach((t, i) => {
          if (t.from === t.to) return;
          entries.push(...buildTransferEntries(`t${String(i)}`, t.from, t.to, eur(t.amount)));
        });
        const total = accounts.reduce((s, id) => s + balanceOf(id, 'EUR', entries), 0n);
        expect(total).toBe(0n);
      }),
    );
  });
});

describe('balanceOf', () => {
  it('ignores other accounts and other currencies', () => {
    const entries = [
      ...buildTransferEntries('t1', 'ext', 'a', eur(1000n)),
      ...buildTransferEntries('t2', 'a', 'b', eur(300n)),
      ...buildTransferEntries('t3', 'ext', 'a', money(999n, 'USD')),
    ];
    expect(balanceOf('a', 'EUR', entries)).toBe(700n);
    expect(balanceOf('b', 'EUR', entries)).toBe(300n);
    expect(balanceOf('ext', 'EUR', entries)).toBe(-1000n);
  });
});

describe('assertCanDebit', () => {
  it('blocks a wallet from going negative', () => {
    expect(() => {
      assertCanDebit('wallet', 100n, eur(101n));
    }).toThrow(InsufficientFundsError);
  });
  it('allows exact balance', () => {
    expect(() => {
      assertCanDebit('wallet', 100n, eur(100n));
    }).not.toThrow();
  });
  it('lets the external account go negative', () => {
    expect(() => {
      assertCanDebit('external', 0n, eur(1n));
    }).not.toThrow();
  });
});
