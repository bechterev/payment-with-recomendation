import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { add, isPositive, money, MoneyError, subtract } from './money.js';

const amount = fc.bigInt({ min: 0n, max: 10n ** 12n });
const eur = (n: bigint): ReturnType<typeof money> => money(n, 'EUR');

describe('money', () => {
  it('add and subtract are inverse', () => {
    fc.assert(
      fc.property(amount, amount, (a, b) => {
        expect(subtract(add(eur(a), eur(b)), eur(b))).toEqual(eur(a));
      }),
    );
  });
  it('rejects negative amounts', () => {
    expect(() => money(-1n, 'EUR')).toThrow(MoneyError);
  });
  it('rejects mixed currencies', () => {
    expect(() => add(eur(1n), money(1n, 'USD'))).toThrow(MoneyError);
    expect(() => subtract(eur(1n), money(1n, 'USD'))).toThrow(MoneyError);
  });
  it('never goes below zero', () => {
    expect(() => subtract(eur(1n), eur(2n))).toThrow('insufficient funds');
  });
  it('isPositive', () => {
    expect(isPositive(eur(0n))).toBe(false);
    expect(isPositive(eur(1n))).toBe(true);
  });
});
