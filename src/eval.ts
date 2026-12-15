import { loadConfig } from './config.js';
import {
  createLanguageModel,
  DEFAULT_SCENARIOS,
  formatReport,
  runEvals,
  verdict,
} from './modules/assistant/index.js';

/**
 * Runs the assistant scenarios against the model configured by ASSISTANT_* (the same variables the
 * service uses, including its limits) on an in-memory ledger. Needs no database.
 *
 *   npm run eval            (EVAL_REPEATS=3, EVAL_MIN_QUALITY=0.8)
 */
const out = (text: string): void => {
  process.stdout.write(`${text}\n`);
};
const number = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
};

const config = loadConfig({
  // The service's own settings are irrelevant here; the evals use no database and no webhooks.
  MONGODB_URI: 'unused',
  PSP_WEBHOOK_SECRET: 'eval-only-not-a-secret',
  AUTH_JWT_SECRET: 'eval-only-not-a-secret-eval-only-not-a-secret',
  ...process.env,
});
if (config.assistant.model === undefined) {
  out('No model configured. Set ASSISTANT_PROVIDER (and the variables it needs), see README.');
  process.exit(2);
}
const repeats = Math.floor(number('EVAL_REPEATS', 3));
const minQuality = number('EVAL_MIN_QUALITY', 0.8);
const model = createLanguageModel(config.assistant.model);

out(
  `Running ${String(DEFAULT_SCENARIOS.length)} scenarios x ${String(repeats)} on ${config.assistant.model.provider}` +
    `${'model' in config.assistant.model ? ` (${config.assistant.model.model})` : ''}...`,
);
const report = await runEvals({
  model,
  repeats,
  limits: config.assistant.options.limits ?? {},
  onRun: (id, index, run) => {
    out(
      `  ${id} #${String(index + 1)}: ${run.failures.length === 0 ? 'ok' : `${String(run.failures.length)} failed`}`,
    );
  },
});
out('');
out(formatReport(report));
const result = verdict(report, minQuality);
out(`\n${result.ok ? 'PASS' : 'FAIL'}: ${result.reason}`);
process.exitCode = result.ok ? 0 : 1;
