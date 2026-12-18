import type { DocHit } from './types.js';

export interface GoldenQuestion {
  readonly question: string;
  /** Files (as the search names them) that hold the answer; any of them counts. Empty: the documents have no answer. */
  readonly sources: readonly string[];
}

export interface QuestionResult {
  readonly question: string;
  /** 1-based place of the first passage from an expected file, or undefined when none was found. */
  readonly rank: number | undefined;
  readonly found: readonly string[];
  /** Similarity of the best passage shown, 0 when nothing was shown. Use it to choose the minimum score. */
  readonly topScore: number;
  /** Similarity of the first passage from an expected file; undefined for a miss or when no answer is expected. */
  readonly rightScore: number | undefined;
}

export interface DocsEvalReport {
  readonly results: readonly QuestionResult[];
  /** Questions with an answer in the documents. */
  readonly answerable: number;
  /** Answerable questions whose answer was the first / one of the first three results. */
  readonly hitAt1: number;
  readonly hitAt3: number;
  /** Mean of 1/rank, 0 for a miss. */
  readonly mrr: number;
  /** Questions without an answer for which nothing was shown, out of how many there were. */
  readonly silent: number;
  readonly unanswerable: number;
}

/** Asks every question and measures how high the right document comes. */
export const evaluateDocsSearch = async (
  search: (question: string, limit: number) => Promise<readonly DocHit[]>,
  golden: readonly GoldenQuestion[],
  limit = 5,
): Promise<DocsEvalReport> => {
  const results: QuestionResult[] = [];
  let hitAt1 = 0;
  let hitAt3 = 0;
  let reciprocal = 0;
  let answerable = 0;
  let silent = 0;
  let unanswerable = 0;
  for (const item of golden) {
    const hits = await search(item.question, limit);
    const index = hits.findIndex((h) => item.sources.includes(h.source));
    const rank = index === -1 ? undefined : index + 1;
    results.push({
      question: item.question,
      rank,
      found: hits.map((h) => h.source),
      topScore: hits[0]?.score ?? 0,
      rightScore: index === -1 ? undefined : hits[index]?.score,
    });
    if (item.sources.length === 0) {
      unanswerable += 1;
      if (hits.length === 0) silent += 1;
      continue;
    }
    answerable += 1;
    if (rank === 1) hitAt1 += 1;
    if (rank !== undefined && rank <= 3) hitAt3 += 1;
    if (rank !== undefined) reciprocal += 1 / rank;
  }
  return {
    results,
    answerable,
    hitAt1,
    hitAt3,
    mrr: answerable === 0 ? 0 : reciprocal / answerable,
    silent,
    unanswerable,
  };
};

const pct = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${String(Math.round((part * 100) / whole))}%`;

export const formatDocsReport = (report: DocsEvalReport): string => {
  const wrong = report.results.filter((r) => r.rightScore === undefined);
  const right = report.results.flatMap((r) => (r.rightScore === undefined ? [] : [r.rightScore]));
  const highestNoAnswer = Math.max(0, ...wrong.map((r) => r.topScore));
  const lowestRight = right.length === 0 ? 0 : Math.min(...right);
  return [
    ...report.results.map((r) => {
      const place = r.rank === undefined ? 'MISS' : `#${String(r.rank)}  `;
      const seen =
        r.rank === undefined ? `  (found: ${r.found.slice(0, 3).join(', ') || 'nothing'})` : '';
      return `${place}  ${r.topScore.toFixed(2)}  ${r.question}${seen}`;
    }),
    '',
    `answer first: ${pct(report.hitAt1, report.answerable)} (${String(report.hitAt1)}/${String(report.answerable)})`,
    `answer in top 3: ${pct(report.hitAt3, report.answerable)} (${String(report.hitAt3)}/${String(report.answerable)})`,
    `mean reciprocal rank: ${report.mrr.toFixed(2)}`,
    `no answer, nothing shown: ${String(report.silent)}/${String(report.unanswerable)}`,
    `highest score of a passage shown to a question it cannot answer: ${highestNoAnswer.toFixed(2)}`,
    `lowest score of a right passage: ${lowestRight.toFixed(2)}`,
  ].join('\n');
};
