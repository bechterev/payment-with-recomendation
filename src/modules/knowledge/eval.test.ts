import { describe, expect, it } from 'vitest';
import { evaluateDocsSearch, formatDocsReport } from './eval.js';
import type { DocHit } from './types.js';

const hit = (source: string, score = 0.5): DocHit => ({
  id: source,
  source,
  title: source,
  heading: '',
  text: '',
  score,
});
const canned =
  (answers: Record<string, string[]>, start: Record<string, number> = {}) =>
  (question: string): Promise<DocHit[]> =>
    Promise.resolve(
      (answers[question] ?? []).map((source, i) => hit(source, (start[question] ?? 0.9) - i * 0.1)),
    );

describe('evaluateDocsSearch', () => {
  it('measures where the right document comes', async () => {
    const report = await evaluateDocsSearch(
      canned({ q1: ['a.md', 'b.md'], q2: ['x.md', 'y.md', 'b.md'], q3: ['x.md'], q4: ['a.md'] }),
      [
        { question: 'q1', sources: ['a.md'] },
        { question: 'q2', sources: ['b.md', 'c.md'] },
        { question: 'q3', sources: ['b.md'] },
        { question: 'q4', sources: [] },
        { question: 'q5', sources: [] },
      ],
    );

    expect(report.results.map((r) => r.rank)).toEqual([1, 3, undefined, undefined, undefined]);
    expect(report).toMatchObject({
      answerable: 3,
      hitAt1: 1,
      hitAt3: 2,
      unanswerable: 2,
      silent: 1,
    });
    expect(report.mrr).toBeCloseTo((1 + 1 / 3) / 3);
  });
  it('does not count a fourth place as one of the first three', async () => {
    const report = await evaluateDocsSearch(canned({ q: ['x', 'y', 'z', 'a.md'] }), [
      { question: 'q', sources: ['a.md'] },
    ]);

    expect(report).toMatchObject({ hitAt1: 0, hitAt3: 0 });
    expect(report.results[0]?.rank).toBe(4);
  });
  it('passes the limit on', async () => {
    const seen: number[] = [];

    await evaluateDocsSearch(
      (_q, limit) => {
        seen.push(limit);
        return Promise.resolve([]);
      },
      [{ question: 'q', sources: [] }],
      7,
    );

    expect(seen).toEqual([7]);
  });
  it('has no mean for no questions', async () => {
    expect((await evaluateDocsSearch(canned({}), [])).mrr).toBe(0);
  });
});

describe('formatDocsReport', () => {
  it('lists every question with its place, and the totals', async () => {
    const report = await evaluateDocsSearch(canned({ q1: ['a.md'], q2: ['z.md'] }), [
      { question: 'q1', sources: ['a.md'] },
      { question: 'q2', sources: ['b.md'] },
      { question: 'q3', sources: [] },
    ]);

    const text = formatDocsReport(report);

    expect(text).toContain('#1    0.90  q1');
    expect(text).toContain('MISS  0.90  q2  (found: z.md)');
    expect(text).toContain('answer first: 50% (1/2)');
    expect(text).toContain('answer in top 3: 50% (1/2)');
    expect(text).toContain('mean reciprocal rank: 0.50');
    expect(text).toContain('no answer, nothing shown: 1/1');
  });
  it('says so when there is nothing to measure, and when nothing was found', async () => {
    const text = formatDocsReport(
      await evaluateDocsSearch(canned({}), [{ question: 'q', sources: ['a.md'] }]),
    );

    expect(text).toContain('(found: nothing)');
    expect(formatDocsReport(await evaluateDocsSearch(canned({}), []))).toContain(
      'answer first: n/a',
    );
  });
  it('shows the score of the best passage, and the range the minimum score has to fall in', async () => {
    const report = await evaluateDocsSearch(
      canned(
        { right: ['a.md', 'x.md'], late: ['x.md', 'b.md'], nothing: ['z.md'] },
        { nothing: 0.4 },
      ),
      [
        { question: 'right', sources: ['a.md'] },
        { question: 'late', sources: ['b.md'] },
        { question: 'nothing', sources: [] },
        { question: 'silence', sources: [] },
      ],
    );

    const text = formatDocsReport(report);

    expect(report.results.map((r) => [r.topScore, r.rightScore])).toEqual([
      [0.9, 0.9],
      [0.9, 0.8],
      [0.4, undefined],
      [0, undefined],
    ]);
    expect(text).toContain('#1    0.90  right');
    expect(text).toContain('highest score of a passage shown to a question it cannot answer: 0.40');
    expect(text).toContain('lowest score of a right passage: 0.80');
  });
  it('reports zeros when there is nothing to compare', async () => {
    const text = formatDocsReport(await evaluateDocsSearch(canned({}), []));

    expect(text).toContain('cannot answer: 0.00');
    expect(text).toContain('right passage: 0.00');
  });
});
