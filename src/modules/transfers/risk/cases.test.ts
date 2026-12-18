import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../../shared/clock.js';
import { RiskCaseDecidedError, RiskCaseNotFoundError } from '../errors.js';
import { RiskCaseService } from './cases.js';
import { InMemoryRiskCaseStore, InMemoryRiskStore } from './memory-store.js';
import type { RiskCase } from './types.js';

const time = { now: Date.parse('2026-12-01T10:00:00.000Z') };
const clock: Clock = { now: () => new Date(time.now) };
const open = (id: string, minutes: number): RiskCase => ({
  id,
  userId: 'alice',
  score: 70,
  bucket: 'high',
  rulesVersion: '2026-12-v2',
  status: 'open',
  openedAt: new Date(Date.parse('2026-12-01T09:00:00.000Z') + minutes * 60_000),
});

let store: InMemoryRiskCaseStore;
let service: RiskCaseService;
let assessments: InMemoryRiskStore;
beforeEach(async () => {
  store = new InMemoryRiskCaseStore();
  assessments = new InMemoryRiskStore();
  service = new RiskCaseService({ store, clock, assessments });
  await store.open(open('t-2', 5));
  await store.open(open('t-1', 1));
});

describe('RiskCaseService', () => {
  it('lists the oldest case first and by status', async () => {
    expect((await service.list('open')).map((c) => c.id)).toEqual(['t-1', 't-2']);
    expect(await service.list('confirmed')).toEqual([]);
  });
  it('lists no more than asked of the store', async () => {
    expect(await store.list(undefined, 1)).toHaveLength(1);
  });
  it('lists every case when no status is given', async () => {
    await service.decide({ operatorId: 'ops', caseId: 't-1', decision: 'dismissed', note: 'ok' });

    expect(await service.list(undefined)).toHaveLength(2);
    expect((await service.list('open')).map((c) => c.id)).toEqual(['t-2']);
  });
  it('records who decided, when, what and why', async () => {
    const decided = await service.decide({
      operatorId: 'ops-1',
      caseId: 't-1',
      decision: 'confirmed',
      note: 'customer confirmed the takeover',
    });

    expect(decided).toMatchObject({
      id: 't-1',
      status: 'confirmed',
      decidedBy: 'ops-1',
      decidedAt: new Date(time.now),
      note: 'customer confirmed the takeover',
    });
    expect(await store.get('t-1')).toEqual(decided);
  });
  it('refuses an unknown case', async () => {
    await expect(
      service.decide({ operatorId: 'ops', caseId: 'nope', decision: 'confirmed', note: 'x' }),
    ).rejects.toBeInstanceOf(RiskCaseNotFoundError);
  });
  it('lets a case be decided once: the second decision, even by the same operator, is refused', async () => {
    await service.decide({ operatorId: 'ops', caseId: 't-1', decision: 'dismissed', note: 'ok' });

    await expect(
      service.decide({ operatorId: 'ops', caseId: 't-1', decision: 'confirmed', note: 'no' }),
    ).rejects.toBeInstanceOf(RiskCaseDecidedError);
    expect((await store.get('t-1'))?.status).toBe('dismissed');
  });
  it('lets only one of two simultaneous decisions win', async () => {
    const results = await Promise.allSettled([
      service.decide({ operatorId: 'a', caseId: 't-1', decision: 'confirmed', note: 'x' }),
      service.decide({ operatorId: 'b', caseId: 't-1', decision: 'dismissed', note: 'y' }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
  it('keeps the first case of a payment', async () => {
    expect(await store.open({ ...open('t-1', 9), score: 99 })).toBe(false);
    expect((await store.get('t-1'))?.score).toBe(70);
  });
  it('reports how the rules fared in the decided cases, using the assessment that raised each', async () => {
    const reason = { code: 'fan_in', weight: 30, evidence: {} };
    const base = {
      userId: 'alice',
      currency: 'EUR',
      score: 70,
      bucket: 'high',
      features: {},
      paramsHash: 'h',
      computedAt: new Date(time.now),
    } as const;
    await assessments.save({ ...base, transferId: 't-1', rulesVersion: '2026-12-v1', reasons: [] });
    await assessments.save({
      ...base,
      transferId: 't-1',
      rulesVersion: '2026-12-v2',
      reasons: [reason],
    });
    await assessments.save({
      ...base,
      transferId: 't-2',
      rulesVersion: '2026-12-v2',
      reasons: [reason],
    });
    await service.decide({ operatorId: 'ops', caseId: 't-1', decision: 'confirmed', note: 'x' });
    await service.decide({ operatorId: 'ops', caseId: 't-2', decision: 'dismissed', note: 'y' });

    expect(await service.stats()).toEqual({
      decided: 2,
      confirmed: 1,
      dismissed: 1,
      rules: [{ code: 'fan_in', fired: 2, confirmed: 1, dismissed: 1, precisionPct: 50 }],
    });
  });
});
