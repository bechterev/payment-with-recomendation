import { describe, expect, it } from 'vitest';
import { signatureHeader, verifySignature } from './psp-signature.js';

const secret = 'test-secret-0123456789';
const body = Buffer.from('{"id":"evt_1"}');
const now = 1_700_000_000;
const verify = (
  header: string | undefined,
  over: { raw?: Buffer; at?: number; key?: string } = {},
): boolean =>
  verifySignature({
    secret: over.key ?? secret,
    header,
    rawBody: over.raw ?? body,
    nowSeconds: over.at ?? now,
    toleranceSeconds: 300,
  });

describe('verifySignature', () => {
  it('accepts a correct signature', () => {
    expect(verify(signatureHeader(secret, now, body))).toBe(true);
  });
  it('rejects a body changed by one byte', () => {
    expect(verify(signatureHeader(secret, now, body), { raw: Buffer.from('{"id":"evt_2"}') })).toBe(
      false,
    );
  });
  it('rejects a signature made with another secret', () => {
    expect(verify(signatureHeader('another-secret-0123456789', now, body))).toBe(false);
  });
  it('rejects a timestamp that was altered after signing', () => {
    const header = signatureHeader(secret, now, body).replace(
      `t=${String(now)}`,
      `t=${String(now + 1)}`,
    );
    expect(verify(header)).toBe(false);
  });
  it('accepts the edge of the tolerance window and rejects beyond it, in both directions', () => {
    expect(verify(signatureHeader(secret, now - 300, body))).toBe(true);
    expect(verify(signatureHeader(secret, now - 301, body))).toBe(false);
    expect(verify(signatureHeader(secret, now + 300, body))).toBe(true);
    expect(verify(signatureHeader(secret, now + 301, body))).toBe(false);
  });
  it.each([
    undefined,
    '',
    'garbage',
    't=abc,v1=00',
    `t=${String(now)}`,
    `v1=${'0'.repeat(64)}`,
    `t=${String(now)},v1=nothex`,
    `t=${String(now)},v1=${'0'.repeat(63)}`,
  ])('rejects a malformed header: %s', (header) => {
    expect(verify(header)).toBe(false);
  });
});
