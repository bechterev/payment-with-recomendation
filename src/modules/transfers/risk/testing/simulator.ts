import type { Clock } from '../../../../shared/clock.js';
import { money } from '../../../../shared/money.js';
import type { AccountRecord, KycPolicy } from '../../ports.js';
import { InMemoryStore } from '../../testing/in-memory.js';
import { pspAccountId, PSP_OWNER } from '../../topup-service.js';
import { TransferService } from '../../transfer-service.js';
import { InMemoryRiskStore } from '../memory-store.js';
import { RiskMonitor } from '../monitor.js';
import { DEFAULT_RISK_PARAMS, type RiskParams } from '../params.js';
import { RULES_VERSIONS, type RulesVersion } from '../rules.js';
import type { RiskAssessment } from '../types.js';

/**
 * A month of invented behaviour with the truth known, to measure the risk rules on (ADR 0027). It runs
 * through the real transfer service and the real monitor, so the history the rules read is the history
 * the payments really made. Everything comes from one seed: the same seed always gives the same month.
 *
 * What it is NOT: evidence about real fraud. The fraud here is what we imagined; the honest nasty
 * cases (a big legitimate purchase, a busy shop, a person who tops up and spends) are in on purpose.
 */

export type Scenario =
  | 'normal'
  | 'merchant'
  | 'big_purchase'
  | 'takeover'
  | 'card_cash_out'
  | 'mule_fan_in'
  | 'mule_fan_out'
  | 'mule_relay'
  | 'topup_spender'
  | 'structuring'
  | 'round_trip';

export const FRAUD_SCENARIOS: readonly Scenario[] = [
  'takeover',
  'card_cash_out',
  'mule_fan_in',
  'mule_fan_out',
  'mule_relay',
  'structuring',
  'round_trip',
];

export interface Labelled {
  readonly transferId: string;
  readonly scenario: Scenario;
  readonly fraud: boolean;
}

export interface Simulation {
  readonly labelled: readonly Labelled[];
  /** By rules version, then payment. Every version saw exactly the same payments. */
  readonly assessments: ReadonlyMap<RulesVersion, ReadonlyMap<string, RiskAssessment>>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse('2026-02-01T00:00:00.000Z');
/** Per-payment limit of the `basic` level in the simulation. */
const BASIC_LIMIT = 50_000n;
const POLICY: KycPolicy = { none: {}, basic: { perTransferMinor: BASIC_LIMIT }, full: {} };

/** A small seeded generator (mulberry32): no `Math.random`, so a run can be repeated exactly. */
const generator = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Step {
  readonly at: number;
  readonly order: number;
  readonly run: () => Promise<void>;
}

export const simulate = async (
  seed: number,
  params: RiskParams = DEFAULT_RISK_PARAMS,
  versions: readonly RulesVersion[] = RULES_VERSIONS,
): Promise<Simulation> => {
  const random = generator(seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(random() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error('nothing to pick from');
    return item;
  };
  /** `count` different items, in random order. */
  const sample = <T>(items: readonly T[], count: number): T[] => {
    const left = [...items];
    const out: T[] = [];
    while (out.length < count && left.length > 0)
      out.push(left.splice(int(0, left.length - 1), 1)[0] as T);
    return out;
  };

  const time = { now: START };
  const clock: Clock = { now: () => new Date(time.now) };
  const store = new InMemoryStore();
  const risk = new InMemoryRiskStore();
  const monitor = new RiskMonitor({
    accounts: store.accounts,
    history: store.history,
    uow: store.uow,
    store: risk,
    clock,
    params,
    versions,
    kycPolicy: POLICY,
  });
  let ids = 0;
  const transfers = new TransferService({
    uow: store.uow,
    clock,
    newId: () => `t${String((ids += 1)).padStart(6, '0')}`,
    onCompleted: (t) => monitor.observe(t),
  });
  store.seed(
    { id: pspAccountId('EUR'), ownerId: PSP_OWNER, kind: 'external', currency: 'EUR' },
    0n,
  );

  const labelled: Labelled[] = [];
  const plan: Step[] = [];
  const wallets = new Map<string, AccountRecord>();
  const wallet = (name: string, createdAt: number, balance = 1_000_000_000n): AccountRecord => {
    const record: AccountRecord = {
      id: `w-${name}`,
      ownerId: name,
      kind: 'wallet',
      currency: 'EUR',
    };
    store.seed(record, balance, new Date(createdAt));
    wallets.set(name, record);
    return record;
  };
  const walletOf = (name: string): AccountRecord => {
    const found = wallets.get(name);
    if (found === undefined) throw new Error(`no wallet ${name}`);
    return found;
  };
  const schedule = (at: number, run: () => Promise<void>): void => {
    plan.push({ at, order: plan.length, run });
  };
  let keys = 0;
  const send = (
    at: number,
    from: string,
    to: string,
    cents: number | bigint,
    scenario: Scenario,
    fraud: boolean,
  ): void => {
    schedule(at, async () => {
      const { transfer } = await transfers.execute({
        ownerId: from,
        idempotencyKey: `k${String((keys += 1))}`,
        fromAccountId: walletOf(from).id,
        toAccountId: walletOf(to).id,
        amount: money(BigInt(cents), 'EUR'),
      });
      labelled.push({ transferId: transfer.id, scenario, fraud });
    });
  };
  const topUp = (at: number, to: string, cents: number | bigint): void => {
    schedule(at, async () => {
      await transfers.execute({
        ownerId: PSP_OWNER,
        idempotencyKey: `top${String((keys += 1))}`,
        fromAccountId: pspAccountId('EUR'),
        toAccountId: walletOf(to).id,
        amount: money(BigInt(cents), 'EUR'),
        toMustBeWallet: true,
      });
    });
  };
  const old = START - 60 * DAY;
  const late = (): number => START + int(20, 28) * DAY + int(8, 20) * HOUR;

  // --- Ordinary people: regular payees, small payments, now and then someone new. -----------------
  const people = Array.from({ length: 40 }, (_, i) => `u${String(i)}`);
  for (const name of people) wallet(name, old);
  const level = new Set(['s0', 's1', 's2']);
  for (const name of people) {
    const regular = sample(
      people.filter((p) => p !== name),
      4,
    );
    for (let i = 0; i < 22; i += 1) {
      const to = random() < 0.9 ? pick(regular) : pick(people.filter((p) => p !== name));
      const cents = 500 + Math.floor(random() ** 2 * 9000);
      send(START + int(0, 30 * DAY - 1), name, to, cents, 'normal', false);
    }
  }
  // Some top up and spend most of it a few hours later: honest "money in, money out".
  for (const name of sample(people, 6)) {
    const at = START + int(2, 28) * DAY + int(8, 14) * HOUR;
    const amount = BigInt(int(30_000, 50_000));
    topUp(at, name, amount);
    send(
      at + int(1, 3) * HOUR,
      name,
      pick(people.filter((p) => p !== name)),
      (amount * 85n) / 100n,
      'normal',
      false,
    );
  }
  // A shop: many different customers in one day.
  for (const shop of ['m0', 'm1']) {
    wallet(shop, old);
    for (let day = 0; day < 3; day += 1) {
      const base = START + int(2, 28) * DAY + 9 * HOUR;
      for (const customer of sample(people, int(6, 10))) {
        send(base + int(0, 8 * HOUR), customer, shop, int(1500, 6000), 'merchant', false);
      }
    }
  }
  // A big, legitimate payment to someone new (a deposit, a car).
  for (const [i, name] of sample(people, 3).entries()) {
    wallet(`l${String(i)}`, old);
    send(
      START + int(10, 28) * DAY + 11 * HOUR,
      name,
      `l${String(i)}`,
      int(120_000, 250_000),
      'big_purchase',
      false,
    );
  }

  // --- Fraud. --------------------------------------------------------------------------------------
  // Account takeover: a long-standing user suddenly pays brand-new accounts, a lot, fast.
  for (const [i, victim] of sample(people, 4).entries()) {
    const mules = [
      wallet(`x${String(i)}a`, late() - 2 * DAY).ownerId,
      wallet(`x${String(i)}b`, late() - 2 * DAY).ownerId,
    ];
    let at = late();
    for (let k = 0; k < 6; k += 1) {
      send(at, victim, pick(mules), int(60_000, 140_000), 'takeover', true);
      at += int(5, 8) * MINUTE;
    }
  }
  // Card cash-out: a new wallet is topped up from a (stolen) card and emptied within the hour.
  for (let i = 0; i < 4; i += 1) {
    const at = late();
    const fraudster = wallet(`f${String(i)}`, at - HOUR, 0n).ownerId;
    const mule = wallet(`xc${String(i)}`, at - 3 * DAY).ownerId;
    topUp(at, fraudster, 50_000);
    send(at + int(20, 40) * MINUTE, fraudster, mule, 45_000, 'card_cash_out', true);
  }
  // Mule collecting: many different people pay one account within hours (scam victims).
  for (let i = 0; i < 2; i += 1) {
    const mule = wallet(`mf${String(i)}`, late() - 2 * DAY).ownerId;
    const base = late();
    for (const victim of sample(people, 8)) {
      send(base + int(0, 6 * HOUR), victim, mule, int(10_000, 30_000), 'mule_fan_in', true);
    }
  }
  // Mule passing money on: one account pays many new accounts within two hours.
  for (let i = 0; i < 2; i += 1) {
    const mule = wallet(`mo${String(i)}`, late() - 3 * DAY, 5_000_000n).ownerId;
    const base = late();
    for (let k = 0; k < 6; k += 1) {
      const out = wallet(`xo${String(i)}${String(k)}`, base - 2 * DAY).ownerId;
      send(base + k * int(10, 20) * MINUTE, mule, out, int(8_000, 15_000), 'mule_fan_out', true);
    }
  }
  // Splitting: payments just under the per-payment limit of a verified level.
  for (const name of level) {
    wallet(name, old);
    schedule(START, () =>
      store.uow.run((tx) =>
        tx.kyc.set({ userId: name, level: 'basic', setBy: 'ops', setAt: new Date(START) }),
      ),
    );
    const base = late();
    for (let k = 0; k < 5; k += 1) {
      const to = wallet(`ys${name}${String(k)}`, base - 5 * DAY).ownerId;
      send(base + k * int(2, 4) * HOUR, name, to, int(48_000, 50_000), 'structuring', true);
    }
  }
  // Layering: a large sum goes to an account and most of it comes straight back.
  for (let i = 0; i < 3; i += 1) {
    const a = wallet(`ra${String(i)}`, old).ownerId;
    const b = wallet(`rb${String(i)}`, old).ownerId;
    const at = late();
    send(at, a, b, 150_000, 'round_trip', true);
    send(at + int(1, 3) * HOUR, b, a, 145_000, 'round_trip', true);
  }
  // Mule relay: victims pay an account, which sends most of what came in on to another account within
  // hours, and goes on collecting. The first payments look ordinary; the later ones go to an account that
  // is a way station.
  for (let i = 0; i < 2; i += 1) {
    const mule = wallet(`mr${String(i)}`, late() - 2 * DAY).ownerId;
    const onward = wallet(`xr${String(i)}`, late() - 4 * DAY).ownerId;
    const base = late();
    const victims = sample(people, 8);
    for (let wave = 0; wave < 4; wave += 1) {
      const start = base + wave * 3 * HOUR;
      const pair = victims.slice(wave * 2, wave * 2 + 2).map((victim, k) => ({
        victim,
        cents: BigInt(int(20_000, 35_000)),
        at: start + k * 30 * MINUTE,
      }));
      for (const p of pair) send(p.at, p.victim, mule, p.cents, 'mule_relay', true);
      const collected = pair.reduce((sum, p) => sum + p.cents, 0n);
      send(start + 105 * MINUTE, mule, onward, (collected * 9n) / 10n, 'mule_relay', true);
    }
  }

  // Honest money that passes through: a new wallet is topped up from a card and pays the rent, or pays the
  // rent and is then paid a salary; later a friend sends something. No fraud, and a rule about
  // "money in, money straight out" must not take these accounts for way stations.
  const employer = wallet('employer', old).ownerId;
  for (let i = 0; i < 4; i += 1) {
    const day = START + int(3, 27) * DAY + 9 * HOUR;
    const person = wallet(`ts${String(i)}`, day - 2 * DAY).ownerId;
    const landlord = pick(people);
    const friend = pick(people);
    if (i % 2 === 0) {
      topUp(day, person, 60_000n);
      send(day + HOUR, person, landlord, 50_000n, 'topup_spender', false);
    } else {
      send(day, person, landlord, 50_000n, 'topup_spender', false);
      send(day + 2 * HOUR, employer, person, 60_000n, 'topup_spender', false);
    }
    send(day + 5 * HOUR, friend, person, 5_000n, 'topup_spender', false);
  }

  // --- Run the month in order. ---------------------------------------------------------------------
  for (const step of [...plan].sort((x, y) => x.at - y.at || x.order - y.order)) {
    time.now = step.at;
    await step.run();
  }
  const assessments = new Map<RulesVersion, Map<string, RiskAssessment>>();
  for (const version of versions) {
    const ofVersion = new Map<string, RiskAssessment>();
    for (const a of await risk.find({ rulesVersion: version, limit: Number.MAX_SAFE_INTEGER })) {
      ofVersion.set(a.transferId, a);
    }
    assessments.set(version, ofVersion);
  }
  return { labelled, assessments };
};

export interface ScenarioScore {
  readonly payments: number;
  readonly flagged: number;
}

export interface Report {
  readonly payments: number;
  readonly flagged: number;
  readonly fraudPayments: number;
  readonly caught: number;
  /** Of what was flagged, the share that was fraud. */
  readonly precision: number;
  /** Of the fraud, the share that was flagged. */
  readonly recall: number;
  /** The share of all payments that was flagged: what the operators would have to look at. */
  readonly alertRate: number;
  readonly byScenario: Readonly<Record<string, ScenarioScore>>;
}

const ratio = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);

/** "Flagged" means the medium or high bucket. A payment without an assessment counts as not flagged. */
export const report = (simulation: Simulation, version: RulesVersion): Report => {
  const assessed = simulation.assessments.get(version);
  const byScenario: Record<string, { payments: number; flagged: number }> = {};
  let flagged = 0;
  let fraudPayments = 0;
  let caught = 0;
  for (const item of simulation.labelled) {
    const isFlagged = (assessed?.get(item.transferId)?.bucket ?? 'low') !== 'low';
    const entry = (byScenario[item.scenario] ??= { payments: 0, flagged: 0 });
    entry.payments += 1;
    if (isFlagged) {
      entry.flagged += 1;
      flagged += 1;
    }
    if (item.fraud) {
      fraudPayments += 1;
      if (isFlagged) caught += 1;
    }
  }
  const payments = simulation.labelled.length;
  return {
    payments,
    flagged,
    fraudPayments,
    caught,
    precision: ratio(caught, flagged),
    recall: ratio(caught, fraudPayments),
    alertRate: ratio(flagged, payments),
    byScenario,
  };
};

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** A table for a person: per scenario, how many payments and how many were flagged. */
export const formatReport = (r: Report): string =>
  [
    'scenario        fraud  payments  flagged  share',
    ...Object.entries(r.byScenario).map(([name, s]) =>
      [
        name.padEnd(15),
        (FRAUD_SCENARIOS.includes(name as Scenario) ? 'yes' : 'no').padEnd(6),
        String(s.payments).padStart(8),
        String(s.flagged).padStart(8),
        pct(ratio(s.flagged, s.payments)).padStart(8),
      ].join(' '),
    ),
    `payments ${String(r.payments)}, flagged ${String(r.flagged)} (alert rate ${pct(r.alertRate)}), ` +
      `fraud ${String(r.fraudPayments)}, caught ${String(r.caught)}: ` +
      `precision ${pct(r.precision)}, recall ${pct(r.recall)}`,
  ].join('\n');
