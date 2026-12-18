import { loadConfig } from './config.js';
import { DocsSearch, loadChunks, OpenAiEmbedder } from './modules/knowledge/index.js';
import { evaluateDocsSearch, formatDocsReport } from './modules/knowledge/eval.js';
import { GOLDEN } from './modules/knowledge/testing/golden.js';
import { systemClock } from './shared/clock.js';

/**
 * Measures the document search against the embedding model configured by DOCS_EMBEDDING_* on the real
 * documents (DOCS_DIR, default `docs`). Prints where the right document came for each question; use it to
 * choose DOCS_MIN_SCORE (the unanswerable questions must show nothing, the answerable ones must still hit).
 *
 *   npm run docs:eval            (DOCS_EVAL_MIN_HIT3=0.8)
 */
const out = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

const config = loadConfig({
  MONGODB_URI: 'unused',
  PSP_WEBHOOK_SECRET: 'eval-only-not-a-secret',
  AUTH_JWT_SECRET: 'eval-only-not-a-secret-eval-only-not-a-secret',
  ...process.env,
});
if (config.docs === undefined) {
  out(
    'No embedding model configured. Set DOCS_EMBEDDING_BASE_URL and DOCS_EMBEDDING_MODEL, see README.',
  );
  process.exit(2);
}
const minHit3 = Number(process.env['DOCS_EVAL_MIN_HIT3'] ?? '0.8');
if (!Number.isFinite(minHit3) || minHit3 <= 0 || minHit3 > 1) {
  throw new Error('DOCS_EVAL_MIN_HIT3 must be a number above 0 and at most 1');
}
const { dir, embedding, minScore } = config.docs;
const search = new DocsSearch({
  load: () => loadChunks(dir),
  embedder: new OpenAiEmbedder(embedding),
  clock: systemClock,
  minScore,
});

out(
  `Asking ${String(GOLDEN.length)} questions of ${dir} with ${embedding.model} (minimum score ${String(minScore)})...`,
);
const report = await evaluateDocsSearch((q, limit) => search.search(q, limit), GOLDEN);
out('');
out(formatDocsReport(report));
const ok = report.answerable > 0 && report.hitAt3 / report.answerable >= minHit3;
out(
  `\n${ok ? 'PASS' : 'FAIL'}: the answer is in the top 3 for ${String(report.hitAt3)} of ${String(report.answerable)} questions (needs ${String(Math.ceil(minHit3 * report.answerable))}).`,
);
process.exitCode = ok ? 0 : 1;
