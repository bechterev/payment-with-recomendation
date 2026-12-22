import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../../shared/clock.js';
import { ChargebackService, RefundService, ReversalService } from '../adjustments.js';
import { auditLedger } from '../audit.js';
import { pspAccountId, PSP_OWNER, TopUpService } from '../topup-service.js';
import { TransferService } from '../transfer-service.js';
import { runWorkload, type WorkloadServices } from '../testing/workload.js';
import { readAuditInput } from './audit-reader.js';
import { createMongoClient } from './client.js';
import { collectionsOf, type Collections } from './collections.js';
import { ensureIndexes } from './indexes.js';
import { MongoUnitOfWork } from './unit-of-work.js';

const uri = process.env['MONGODB_URI'];
if (!uri) {
  throw new Error('MONGODB_URI is required for integration tests (run `docker compose up -d`).');
}

const OPENING = 1_000n;
const WALLETS = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'].map((id) => ({
  id: `acc-${id}`,
  ownerId: id,
}));
const openings = new Map(WALLETS.map((w) => [w.id, OPENING]));

let client: MongoClient;
let db: Db;
let c: Collections;
let services: WorkloadServices;

beforeAll(async () => {
  client = createMongoClient(uri);
  await client.connect();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  db = client.db(`it_${randomUUID().replaceAll('-', '')}`);
  c = collectionsOf(db);
  await ensureIndexes(db);
  const base = { kind: 'wallet', currency: 'EUR', createdAt: new Date(0) } as const;
  await c.accounts.insertMany([
    ...WALLETS.map((w) => ({ ...base, _id: w.id, ownerId: w.ownerId, balance: OPENING })),
    {
      ...base,
      _id: pspAccountId('EUR'),
      ownerId: PSP_OWNER,
      kind: 'external' as const,
      balance: 0n,
    },
  ]);
  const deps = {
    uow: new MongoUnitOfWork(client, db),
    clock: systemClock,
    newId: () => randomUUID(),
  };
  const transfers = new TransferService(deps);
  services = {
    transfers,
    refunds: new RefundService(deps),
    reversals: new ReversalService(deps),
    chargebacks: new ChargebackService(deps),
    topUps: new TopUpService(transfers),
  };
});
afterEach(async () => {
  await db.dropDatabase();
});

/**
 * ADR 0032: payments, replays, top-ups delivered twice, refunds, reversals and chargebacks, hundreds
 * of requests at once on a handful of accounts, and then the ledger audit over what the database holds.
 * Whatever order the requests ran in, the books must be consistent, and nothing may fail except for
 * the reasons the rules give (no money, nothing left to refund, ...).
 */
describe('a mixed concurrent workload on MongoDB', () => {
  it.each([1, 2, 3])('leaves consistent books (seed %i)', async (seed) => {
    const stats = await runWorkload(services, { seed, waves: 10, perWave: 60, wallets: WALLETS });

    expect(stats.unexpected).toEqual([]);
    expect(auditLedger(await readAuditInput(c, openings))).toEqual([]);
    for (const op of ['pay', 'topUp', 'refund', 'reverse', 'chargeback'] as const) {
      expect(stats.succeeded[op], op).toBeGreaterThan(0);
    }
    expect(stats.replayed).toBeGreaterThan(0);
  });
  // Every request in a wave starts at once on a handful of documents, so MongoDB retries a lot.
  // Every request of a wave starts at once on a handful of documents, so MongoDB retries a lot.
  it('survives a large burst: 3 waves of 120 requests at once', async () => {
    const stats = await runWorkload(services, {
      seed: 11,
      waves: 3,
      perWave: 120,
      wallets: WALLETS,
    });

    expect(stats.unexpected).toEqual([]);
    expect(auditLedger(await readAuditInput(c, openings))).toEqual([]);
  });
  it('notices damage done behind the services’ back', async () => {
    await runWorkload(services, { seed: 5, waves: 3, perWave: 40, wallets: WALLETS });
    await c.accounts.updateOne({ _id: 'acc-w0' }, { $inc: { balance: 1n } });

    const findings = auditLedger(await readAuditInput(c, openings));

    expect(findings.map((f) => f.code)).toEqual(
      expect.arrayContaining(['balance_mismatch', 'money_not_conserved']),
    );
  });
});
