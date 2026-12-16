import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { createMongoClient } from './client.js';
import { MongoProfileRepository } from './profile-repository.js';
import { mongoReadiness } from './readiness.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

let client: MongoClient;
let db: Db;
let profiles: MongoProfileRepository;

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  profiles = new MongoProfileRepository(db, systemClock);
});

describe('profiles on MongoDB', () => {
  it('has no name until one is set', async () => {
    expect(await profiles.get('bob')).toBeUndefined();
  });
  it('stores, replaces and keeps users apart', async () => {
    await profiles.set('bob', 'Bob Keller');
    await profiles.set('alice', 'Alice Smith');
    await profiles.set('bob', 'Robert Keller');

    expect(await profiles.get('bob')).toBe('Robert Keller');
    expect(await profiles.get('alice')).toBe('Alice Smith');
  });
  it('keeps one document per user however often the name is set', async () => {
    await Promise.all([
      profiles.set('bob', 'Bob K'),
      profiles.set('bob', 'Bob L'),
      profiles.set('bob', 'Bob M'),
    ]);

    expect(await db.collection('profiles').countDocuments({ _id: 'bob' as never })).toBe(1);
  });
});

describe('mongoReadiness against a real server', () => {
  it('is true when the database is reachable', async () => {
    expect(await mongoReadiness(db)()).toBe(true);
  });
});
