import type { HistoryCursor } from '../ports.js';

const TOKEN = /^[A-Za-z0-9_-]{1,200}$/;
const PAYLOAD = /^(\d{1,13})\.([A-Za-z0-9._:-]{1,64})$/;

/** Opaque to clients: base64url of `<createdAt ms>.<transfer id>`. */
export const encodeCursor = (c: HistoryCursor): string =>
  Buffer.from(`${String(c.createdAt.getTime())}.${c.id}`, 'utf8').toString('base64url');

/** Strict: anything that is not exactly what encodeCursor produces is rejected. */
export const decodeCursor = (token: string): HistoryCursor | undefined => {
  if (!TOKEN.test(token)) return undefined;
  const match = PAYLOAD.exec(Buffer.from(token, 'base64url').toString('utf8'));
  const [, ms, id] = match ?? [];
  if (ms === undefined || id === undefined) return undefined;
  const cursor = { createdAt: new Date(Number(ms)), id };
  return encodeCursor(cursor) === token ? cursor : undefined;
};
