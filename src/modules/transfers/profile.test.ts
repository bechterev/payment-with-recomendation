import { describe, expect, it } from 'vitest';
import { maskName, parseDisplayName } from './profile.js';

describe('parseDisplayName', () => {
  it.each([
    ['Bob Keller', 'Bob Keller'],
    ['  Bob   Keller  ', 'Bob Keller'],
    ['Анна Петрова', 'Анна Петрова'],
    ["Mary-Jane O'Neil", "Mary-Jane O'Neil"],
    ['José Ñúñez', 'José Ñúñez'],
    ['Bob', 'Bob'],
    ['A', 'A'],
  ])('accepts %j as %j', (input, expected) => {
    expect(parseDisplayName(input)).toBe(expected);
  });
  it.each([
    '',
    '   ',
    'x'.repeat(61),
    'Bob 2',
    'Bob\nKeller',
    'Bob\u0000',
    '<b>Bob</b>',
    'Bob; DROP',
    '-Bob',
    "'Bob",
    '123',
    'Bob‮Keller',
    'Bob​Keller',
  ])('rejects %j', (input) => {
    expect(parseDisplayName(input)).toBeUndefined();
  });
  it('accepts exactly 60 characters', () => {
    expect(parseDisplayName('x'.repeat(60))).toBe('x'.repeat(60));
  });
});

describe('maskName', () => {
  it.each([
    ['Bob Keller', 'Bob K.'],
    ['Anna Maria Petrova', 'Anna P.'],
    ['Анна Петрова', 'Анна П.'],
    ['Bob', 'B***'],
    ['é', 'é***'],
    ['Mary-Jane O’Neil', 'Mary-Jane O.'],
  ])('shows %j as %j', (input, expected) => {
    expect(maskName(input)).toBe(expected);
  });
  it('never reveals more than the first word and one letter of the last', () => {
    const masked = maskName('Bob Middle Keller');

    expect(masked).not.toContain('Middle');
    expect(masked).not.toContain('eller');
  });
  it('keeps an astral first letter whole', () => {
    expect(maskName('𝐀𝐛 𝐂d')).toBe('𝐀𝐛 𝐂.');
  });
});
