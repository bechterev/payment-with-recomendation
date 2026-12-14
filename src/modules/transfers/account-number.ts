import { randomInt } from 'node:crypto';

/**
 * Public account number: ten random digits plus two check digits (ISO 7064 MOD 97-10, as in IBANs).
 * Twelve digits in total, never starting with zero. The check digits catch every single mistyped
 * digit and every swap of two neighbouring digits, so a typo cannot reach someone else's account
 * by accident, and a guessed number is rejected before any lookup.
 * It is not a secret and not an internal id: the internal id never leaves the service.
 */
const BODY = /^[1-9]\d{9}$/;
const NUMBER = /^[1-9]\d{11}$/;
const MAX_INPUT_LENGTH = 40;

const checkDigits = (body: string): string => {
  const rest = Number((BigInt(body) * 100n) % 97n);
  return String(98 - rest).padStart(2, '0');
};

export const buildAccountNumber = (body: string): string => {
  if (!BODY.test(body))
    throw new Error('an account number body is ten digits, not starting with 0');
  return `${body}${checkDigits(body)}`;
};

export const randomAccountNumber = (): string => {
  const digits = [String(randomInt(1, 10))];
  for (let i = 0; i < 9; i += 1) digits.push(String(randomInt(0, 10)));
  return buildAccountNumber(digits.join(''));
};

/**
 * Reads what a person typed or pasted: spaces and dashes between the digits are fine, anything else
 * is not. Returns the plain twelve digits, or undefined when it is not a valid number.
 */
export const parseAccountNumber = (input: string): string | undefined => {
  if (input.length > MAX_INPUT_LENGTH) return undefined;
  const plain = input.replace(/^ +| +$/g, '').replace(/[ -]/g, '');
  if (!NUMBER.test(plain)) return undefined;
  return BigInt(plain) % 97n === 1n ? plain : undefined;
};

/** `1234 5678 9092`, for people. */
export const formatAccountNumber = (number: string): string =>
  number.replace(/(\d{4})(?=\d)/g, '$1 ');
