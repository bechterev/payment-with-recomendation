import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './history-cursor.js';

describe('history cursor', () => {
  it('round-trips', () => {
    const cursor = { createdAt: new Date(1_700_000_000_123), id: 'a1b2-c3' };

    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });
  it('is URL-safe', () => {
    expect(encodeCursor({ createdAt: new Date(0), id: '~'.repeat(0) + 'x'.repeat(40) })).toMatch(
      /^[A-Za-z0-9_-]+$/,
    );
  });
  it.each([
    '',
    'not a cursor',
    '!!!',
    'A'.repeat(201),
    Buffer.from('abc.def', 'utf8').toString('base64url'),
    Buffer.from('123', 'utf8').toString('base64url'),
    Buffer.from('1.id with space', 'utf8').toString('base64url'),
    Buffer.from('12345678901234.id', 'utf8').toString('base64url'),
    Buffer.from('01.id', 'utf8').toString('base64url'),
    `${encodeCursor({ createdAt: new Date(5), id: 'x' })}=`,
  ])('rejects %s', (token) => {
    expect(decodeCursor(token)).toBeUndefined();
  });
});
