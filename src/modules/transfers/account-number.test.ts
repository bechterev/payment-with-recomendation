import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildAccountNumber,
  formatAccountNumber,
  parseAccountNumber,
  randomAccountNumber,
} from './account-number.js';

/** Worked out independently (Python): check = 98 - (body * 100 mod 97), valid when number mod 97 == 1. */
const VECTORS: readonly [string, string][] = [
  ['1234567890', '123456789092'],
  ['9999999999', '999999999951'],
  ['1000000000', '100000000093'],
];

const body = fc
  .integer({ min: 1, max: 9 })
  .chain((first) =>
    fc
      .array(fc.integer({ min: 0, max: 9 }), { minLength: 9, maxLength: 9 })
      .map((rest) => `${String(first)}${rest.join('')}`),
  );
const valid = body.map(buildAccountNumber);

describe('buildAccountNumber', () => {
  it.each(VECTORS)('adds the right check digits to %s', (b, expected) => {
    expect(buildAccountNumber(b)).toBe(expected);
  });
  it.each(['', '123', '12345678901', 'abcdefghij', '0123456789', '12345 6789'])(
    'refuses a body that is not ten digits without a leading zero: %j',
    (b) => {
      expect(() => buildAccountNumber(b)).toThrow();
    },
  );
});

describe('parseAccountNumber', () => {
  it.each(VECTORS)('accepts a correct number (%s -> %s)', (_b, n) => {
    expect(parseAccountNumber(n)).toBe(n);
  });
  it('reads the printed form back', () => {
    const printed = formatAccountNumber('123456789092');

    expect(printed).toBe('1234 5678 9092');
    expect(parseAccountNumber(printed)).toBe('123456789092');
    expect(parseAccountNumber('1234-5678-9092')).toBe('123456789092');
    expect(parseAccountNumber('  123456789092  ')).toBe('123456789092');
  });
  it.each([
    '',
    '   ',
    '12345678909',
    '1234567890921',
    '12345678909x',
    '١٢٣٤٥٦٧٨٩٠٩٢',
    '1234_5678_9092',
    '1234.5678.9092',
    '+123456789092',
    '123456789092\n',
    '1'.repeat(500),
  ])('rejects %j', (input) => {
    expect(parseAccountNumber(input)).toBeUndefined();
  });
  it('rejects a number with a leading zero even when its check digits happen to be right', () => {
    expect(parseAccountNumber('012345678978')).toBeUndefined();
  });
  it('rejects absurdly long input even when it would be valid without the padding', () => {
    expect(parseAccountNumber(`1234${' '.repeat(40)}56789092`)).toBeUndefined();
    expect(parseAccountNumber('1234 5678 9092')).toBe('123456789092');
  });
  it('rejects a wrong check digit', () => {
    expect(parseAccountNumber('123456789093')).toBeUndefined();
    expect(parseAccountNumber('123456789000')).toBeUndefined();
  });
});

describe('check digits (property tests)', () => {
  it('every generated number parses back to itself', () => {
    fc.assert(
      fc.property(valid, (n) => {
        expect(parseAccountNumber(n)).toBe(n);
        expect(parseAccountNumber(formatAccountNumber(n))).toBe(n);
      }),
    );
  });
  it('catches every single mistyped digit, check digits included', () => {
    fc.assert(
      fc.property(
        valid,
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 1, max: 9 }),
        (n, i, d) => {
          const old = Number(n[i]);
          const changed = String((old + d) % 10);
          const typo = `${n.slice(0, i)}${changed}${n.slice(i + 1)}`;
          expect(parseAccountNumber(typo)).toBeUndefined();
        },
      ),
    );
  });
  it('catches every swap of two neighbouring different digits', () => {
    fc.assert(
      fc.property(valid, fc.integer({ min: 0, max: 10 }), (n, i) => {
        fc.pre(n[i] !== n[i + 1]);
        const swapped = `${n.slice(0, i)}${n[i + 1] ?? ''}${n[i] ?? ''}${n.slice(i + 2)}`;
        expect(parseAccountNumber(swapped)).toBeUndefined();
      }),
    );
  });
});

describe('randomAccountNumber', () => {
  it('makes valid, twelve-digit numbers that do not start with zero', () => {
    for (let i = 0; i < 200; i += 1) {
      const n = randomAccountNumber();
      expect(n).toMatch(/^[1-9]\d{11}$/);
      expect(parseAccountNumber(n)).toBe(n);
    }
  });
  it('does not repeat in a thousand draws', () => {
    const seen = new Set(Array.from({ length: 1000 }, () => randomAccountNumber()));

    expect(seen.size).toBe(1000);
  });
});

describe('formatAccountNumber', () => {
  it('groups in fours', () => {
    expect(formatAccountNumber('100000000093')).toBe('1000 0000 0093');
  });
});
