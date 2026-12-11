import { createHmac, timingSafeEqual } from 'node:crypto';

/** HMAC-SHA256 over `<timestamp>.<raw body>`, hex encoded. The timestamp is bound to the body. */
export const signPayload = (secret: string, timestamp: number, rawBody: Buffer): string =>
  createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(rawBody)
    .digest('hex');

/** Header format: `t=<unix seconds>,v1=<hex hmac>`. */
export const signatureHeader = (secret: string, timestamp: number, rawBody: Buffer): string =>
  `t=${String(timestamp)},v1=${signPayload(secret, timestamp, rawBody)}`;

export interface VerifyInput {
  readonly secret: string;
  readonly header: string | undefined;
  /** The exact bytes received: re-serialised JSON would not match the signature. */
  readonly rawBody: Buffer;
  readonly nowSeconds: number;
  /** Rejects old (replayed) and far-future timestamps. */
  readonly toleranceSeconds: number;
}

const parseHeader = (header: string): Map<string, string> =>
  new Map(
    header.split(',').flatMap((part): [string, string][] => {
      const i = part.indexOf('=');
      return i > 0 ? [[part.slice(0, i), part.slice(i + 1)]] : [];
    }),
  );

export const verifySignature = (input: VerifyInput): boolean => {
  if (input.header === undefined) return false;
  const parts = parseHeader(input.header);
  const t = parts.get('t');
  const v1 = parts.get('v1');
  if (t === undefined || v1 === undefined) return false;
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const timestamp = Number(t);
  if (Math.abs(input.nowSeconds - timestamp) > input.toleranceSeconds) return false;
  const expected = Buffer.from(signPayload(input.secret, timestamp, input.rawBody), 'hex');
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
};
