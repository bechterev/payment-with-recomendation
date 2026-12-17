import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MongoRevocationStore } from './revocation-store.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let store: MongoRevocationStore;

beforeAll(async () => {
  client = new MongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  store = new MongoRevocationStore(client.db(`it_${randomUUID().replaceAll('-', '')}`));
});

describe('token revocation on MongoDB', () => {
  it('stores a revocation per user', async () => {
    await store.revoke('alice', 100);

    expect(await store.revokedUntil('alice')).toBe(100);
    expect(await store.revokedUntil('bob')).toBeUndefined();
  });
  it('keeps the latest revocation whatever the order of writes', async () => {
    await store.revoke('alice', 200);
    await store.revoke('alice', 100);

    expect(await store.revokedUntil('alice')).toBe(200);
  });
  it('survives many racing first revocations of the same user', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.revoke('alice', 100 + i)));

    expect(await store.revokedUntil('alice')).toBe(119);
  });
});
