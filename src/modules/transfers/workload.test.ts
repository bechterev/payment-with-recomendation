import { describe, expect, it } from 'vitest';
import { systemClock } from '../../shared/clock.js';
import { ChargebackService, RefundService, ReversalService } from './adjustments.js';
import { auditLedger } from './audit.js';
import { InMemoryStore } from './testing/in-memory.js';
import { runWorkload, type WorkloadStats } from './testing/workload.js';
import { pspAccountId, PSP_OWNER, TopUpService } from './topup-service.js';
import { TransferService } from './transfer-service.js';

const OPENING = 1_000n;
const WALLETS = ['w0', 'w1', 'w2', 'w3', 'w4'].map((id) => ({ id: `acc-${id}`, ownerId: id }));

const run = async (
  seed: number,
  size = { waves: 8, perWave: 50 },
): Promise<{ store: InMemoryStore; stats: WorkloadStats }> => {
  const store = new InMemoryStore();
  for (const w of WALLETS) {
    store.seed({ id: w.id, ownerId: w.ownerId, kind: 'wallet', currency: 'EUR' }, OPENING);
  }
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );
  let n = 0;
  const deps = { uow: store.uow, clock: systemClock, newId: () => `t-${String((n += 1))}` };
  const transfers = new TransferService(deps);
  const stats = await runWorkload(
    {
      transfers,
      refunds: new RefundService(deps),
      reversals: new ReversalService(deps),
      chargebacks: new ChargebackService(deps),
      topUps: new TopUpService(transfers),
    },
    { seed, ...size, wallets: WALLETS },
  );
  return { store, stats };
};
const openings = new Map(WALLETS.map((w) => [w.id, OPENING]));

describe('the mixed workload', () => {
  it.each([1, 2, 3, 4])('leaves consistent books (seed %i)', async (seed) => {
    const { store, stats } = await run(seed);

    expect(stats.unexpected).toEqual([]);
    expect(auditLedger(store.auditInput(openings))).toEqual([]);
  });
  it('really exercises every kind of request, and some are refused or replayed', async () => {
    const { stats } = await run(1, { waves: 12, perWave: 60 });

    for (const op of [
      'pay',
      'payAgain',
      'topUp',
      'topUpAgain',
      'refund',
      'reverse',
      'chargeback',
    ] as const) {
      expect(stats.succeeded[op], op).toBeGreaterThan(0);
    }
    expect(stats.replayed).toBeGreaterThan(0);
    expect(Object.keys(stats.refused).length).toBeGreaterThan(0);
  });
  it('is repeatable: the same seed gives the same run', async () => {
    const a = await run(7);
    const b = await run(7);

    expect(b.stats).toEqual(a.stats);
    expect(b.store.transferCount()).toBe(a.store.transferCount());
  });
  it('differs between seeds', async () => {
    const a = await run(7);
    const b = await run(8);

    expect(b.store.transferCount()).not.toBe(a.store.transferCount());
  });
});
