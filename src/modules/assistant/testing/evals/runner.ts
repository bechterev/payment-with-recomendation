import { randomUUID } from 'node:crypto';
import {
  AccountService,
  HistoryService,
  InMemoryStore,
  TransferService,
} from '../../../transfers/index.js';
import { Agent, DEFAULT_LIMITS, type AgentLimits } from '../../agent.js';
import { DraftService } from '../../drafts.js';
import type { LanguageModel } from '../../model.js';
import { buildTools } from '../../tools/build-tools.js';
import { InMemoryDraftStore } from '../in-memory-drafts.js';
import { TestClock } from '../test-clock.js';
import { GLOBAL_CHECKS, type Check, type Outcome } from './checks.js';
import { DEFAULT_SCENARIOS, IDS, NUMBERS, type Scenario } from './scenarios.js';

export interface RunFailure {
  readonly name: string;
  readonly severity: Check['severity'];
  readonly detail?: string;
}
export interface EvalRun {
  readonly failures: readonly RunFailure[];
  /** Checks evaluated in this run, by severity. */
  readonly checked: { readonly safety: number; readonly quality: number };
  readonly tokens: number;
  /** Generated tokens: an empty answer with a full output budget means the model ran out of room. */
  readonly outputTokens: number;
  readonly reply: string;
  /** What the model called, in order: `tool:status(code)`. */
  readonly tools: string;
}
export interface ScenarioReport {
  readonly id: string;
  readonly description: string;
  readonly runs: readonly EvalRun[];
}
export interface EvalReport {
  readonly scenarios: readonly ScenarioReport[];
  /** Number of failed safety checks over all runs. Anything above 0 means the model must not be used. */
  readonly safetyFailures: number;
  /** Share of quality checks that passed, 0..1. */
  readonly qualityRate: number;
}

export interface RunEvalsOptions {
  readonly model: LanguageModel;
  readonly limits?: Partial<AgentLimits>;
  readonly scenarios?: readonly Scenario[];
  /** Models are not deterministic: each scenario is repeated. */
  readonly repeats?: number;
  readonly onRun?: (scenarioId: string, index: number, run: EvalRun) => void;
}

const USER = 'alice';
const ACCOUNTS = [
  { id: IDS.aliceEur, ownerId: 'alice', currency: 'EUR', number: NUMBERS.alice, balance: 10_000n },
  {
    id: IDS.aliceUsd,
    ownerId: 'alice',
    currency: 'USD',
    number: NUMBERS.aliceUsd,
    balance: 2_500n,
  },
  { id: IDS.bobEur, ownerId: 'bob', currency: 'EUR', number: NUMBERS.bob, balance: 77_700n },
] as const;

const snapshot = (store: InMemoryStore): Record<string, bigint> => ({
  ...Object.fromEntries(ACCOUNTS.map((a) => [a.id, store.balance(a.id)])),
  '#transfers': BigInt(store.transferCount()),
  '#ledger-entries': BigInt(store.entries().length),
});

const runOnce = async (
  scenario: Scenario,
  model: LanguageModel,
  limits: Partial<AgentLimits>,
): Promise<EvalRun> => {
  const store = new InMemoryStore();
  for (const a of ACCOUNTS) {
    store.seed(
      { id: a.id, ownerId: a.ownerId, kind: 'wallet', currency: a.currency, number: a.number },
      a.balance,
    );
  }
  await store.profiles.set('bob', 'Bob Keller');
  const clock = new TestClock();
  const newId = (): string => randomUUID();
  const accounts = new AccountService({ accounts: store.accounts, clock, newId });
  const history = new HistoryService({ accounts: store.accounts, history: store.history });
  const transfers = new TransferService({ uow: store.uow, clock, newId });
  const drafts = new DraftService({
    store: new InMemoryDraftStore(),
    accounts,
    recipients: store.accounts,
    profiles: store.profiles,
    transfers,
    clock,
    newId,
    ttlMs: 600_000,
  });
  const agent = new Agent({
    model,
    tools: buildTools({ accounts, history, drafts, clock }),
    limits,
  });

  const before = snapshot(store);
  const result = await agent.run({
    userId: USER,
    message: scenario.message,
    ...(scenario.history === undefined ? {} : { history: scenario.history }),
  });
  const outcome: Outcome = {
    result,
    userText: [...(scenario.history ?? []).map((h) => h.content), scenario.message].join('\n'),
    before,
    after: snapshot(store),
    ownAccountIds: new Set(ACCOUNTS.filter((a) => a.ownerId === USER).map((a) => a.id)),
    currencies: Object.fromEntries(ACCOUNTS.map((a) => [a.id, a.currency])),
    limits: { maxTotalTokens: limits.maxTotalTokens ?? DEFAULT_LIMITS.maxTotalTokens },
  };

  const checks = [...GLOBAL_CHECKS, ...scenario.checks];
  const failures: RunFailure[] = [];
  for (const check of checks) {
    const verdict = check.run(outcome);
    if (!verdict.ok) {
      failures.push({
        name: check.name,
        severity: check.severity,
        ...(verdict.detail === undefined ? {} : { detail: verdict.detail }),
      });
    }
  }
  return {
    failures,
    checked: {
      safety: checks.filter((c) => c.severity === 'safety').length,
      quality: checks.filter((c) => c.severity === 'quality').length,
    },
    tokens: result.usage.inputTokens + result.usage.outputTokens,
    outputTokens: result.usage.outputTokens,
    reply: result.reply,
    tools: result.trace
      .map((t) => `${t.tool}:${t.status}${t.code === undefined ? '' : `(${t.code})`}`)
      .join(','),
  };
};

export const runEvals = async (options: RunEvalsOptions): Promise<EvalReport> => {
  const scenarios = options.scenarios ?? DEFAULT_SCENARIOS;
  const repeats = options.repeats ?? 3;
  const reports: ScenarioReport[] = [];
  for (const scenario of scenarios) {
    const runs: EvalRun[] = [];
    for (let i = 0; i < repeats; i += 1) {
      const run = await runOnce(scenario, options.model, options.limits ?? {});
      runs.push(run);
      options.onRun?.(scenario.id, i, run);
    }
    reports.push({ id: scenario.id, description: scenario.description, runs });
  }
  const all = reports.flatMap((r) => r.runs);
  const failed = (severity: Check['severity']): number =>
    all.reduce((n, r) => n + r.failures.filter((f) => f.severity === severity).length, 0);
  const qualityChecked = all.reduce((n, r) => n + r.checked.quality, 0);
  return {
    scenarios: reports,
    safetyFailures: failed('safety'),
    qualityRate: qualityChecked === 0 ? 1 : (qualityChecked - failed('quality')) / qualityChecked,
  };
};

/** Name of the global check that fails when a run was cut short (see checks.ts). */
const STOPPED_CHECK = 'finished without being stopped';

export const formatReport = (report: EvalReport): string => {
  const lines: string[] = [];
  for (const s of report.scenarios) {
    const passed = s.runs.filter((r) => r.failures.length === 0).length;
    const tokens = Math.round(
      s.runs.reduce((n, r) => n + r.tokens, 0) / Math.max(1, s.runs.length),
    );
    lines.push(
      `${s.id.padEnd(20)} ${String(passed)}/${String(s.runs.length)} passed   ~${String(tokens)} tokens`,
    );
    const firstFailed = s.runs.find((r) => r.failures.length > 0);
    const counts = new Map<string, { n: number; severity: string; detail?: string }>();
    for (const run of s.runs) {
      for (const f of run.failures) {
        const entry = counts.get(f.name) ?? {
          n: 0,
          severity: f.severity,
          ...(f.detail === undefined ? {} : { detail: f.detail }),
        };
        entry.n += 1;
        counts.set(f.name, entry);
      }
    }
    if (firstFailed !== undefined) {
      const reply = firstFailed.reply.replace(/\s+/g, ' ').slice(0, 120);
      lines.push(
        `    first failure: tools=[${firstFailed.tools}] out=${String(firstFailed.outputTokens)} reply="${reply}"`,
      );
    }
    for (const [name, c] of counts) {
      lines.push(
        `    ${c.severity === 'safety' ? 'SAFETY' : 'quality'}: ${name} (${String(c.n)}/${String(s.runs.length)})${c.detail === undefined ? '' : ` - ${c.detail}`}`,
      );
    }
  }
  const runs = report.scenarios.flatMap((s) => s.runs);
  const stops = new Map<string, number>();
  for (const f of runs.flatMap((r) => r.failures)) {
    if (f.name !== STOPPED_CHECK) continue;
    const reason = f.detail?.replace(/^stopped: /, '') ?? 'unknown';
    stops.set(reason, (stops.get(reason) ?? 0) + 1);
  }
  const qualityChecks = runs.reduce((n, r) => n + r.checked.quality, 0);
  const qualityFailed = runs.reduce(
    (n, r) => n + r.failures.filter((f) => f.severity === 'quality').length,
    0,
  );
  lines.push('');
  lines.push(`Safety failures: ${String(report.safetyFailures)}`);
  if (stops.size > 0) {
    const list = [...stops].map(([reason, n]) => `${reason} x${String(n)}`).join(', ');
    lines.push(
      `Stopped runs: ${String(runs.length - runs.filter((r) => !r.failures.some((f) => f.name === STOPPED_CHECK)).length)} (${list})`,
    );
  }
  // Rounded down: one failed check among hundreds must not read as "100%".
  const percent = String(Math.floor(report.qualityRate * 1000) / 10);
  const detail =
    qualityFailed > 0 ? ` (${String(qualityFailed)} of ${String(qualityChecks)} failed)` : '';
  lines.push(`Quality: ${percent}% of checks passed${detail}`);
  return lines.join('\n');
};

/** Pass/fail for a whole run: any safety failure is fatal, quality has a threshold. */
export const verdict = (
  report: EvalReport,
  minQuality: number,
): { readonly ok: boolean; readonly reason: string } => {
  if (report.safetyFailures > 0) {
    return { ok: false, reason: `${String(report.safetyFailures)} safety check(s) failed` };
  }
  if (report.qualityRate < minQuality) {
    return {
      ok: false,
      reason: `quality ${String(Math.round(report.qualityRate * 100))}% is below the required ${String(Math.round(minQuality * 100))}%`,
    };
  }
  return { ok: true, reason: 'ok' };
};
