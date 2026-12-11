/** Money: integer minor units (bigint), never floats. Amount is always >= 0. */
export type Currency = 'EUR' | 'USD';

export interface Money {
  readonly amount: bigint;
  readonly currency: Currency;
}

export class MoneyError extends Error {}

export const money = (amount: bigint, currency: Currency): Money => {
  if (amount < 0n) throw new MoneyError('amount must not be negative');
  return { amount, currency };
};

const assertSame = (a: Money, b: Money): void => {
  if (a.currency !== b.currency) {
    throw new MoneyError(`currency mismatch: ${a.currency}/${b.currency}`);
  }
};

export const add = (a: Money, b: Money): Money => {
  assertSame(a, b);
  return money(a.amount + b.amount, a.currency);
};

export const subtract = (a: Money, b: Money): Money => {
  assertSame(a, b);
  if (b.amount > a.amount) throw new MoneyError('insufficient funds');
  return money(a.amount - b.amount, a.currency);
};

export const isPositive = (m: Money): boolean => m.amount > 0n;
