import { beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { DocsSearch, DocsUnavailableError } from './docs-search.js';
import { BagEmbedder } from './testing/bag-embedder.js';
import type { DocChunk, Embedder } from './types.js';

const time = { now: 0 };
const clock: Clock = { now: () => new Date(time.now) };
const chunks: DocChunk[] = [
  {
    id: 'a',
    source: 'a.md',
    title: 'Refunds',
    heading: 'Decision',
    text: 'operators refund a payment',
  },
  {
    id: 'b',
    source: 'b.md',
    title: 'Ledger',
    heading: 'Context',
    text: 'double entry bookkeeping',
  },
];

let embedder: BagEmbedder;
let loads: number;
const make = (over: Partial<ConstructorParameters<typeof DocsSearch>[0]> = {}): DocsSearch =>
  new DocsSearch({
    load: () => {
      loads += 1;
      return Promise.resolve(chunks);
    },
    embedder,
    clock,
    minScore: 0.2,
    ...over,
  });

beforeEach(() => {
  time.now = 0;
  loads = 0;
  embedder = new BagEmbedder();
});

describe('DocsSearch', () => {
  it('finds the passage a question is about, with its place and a rounded score', async () => {
    const hits = await make().search('refund a payment', 5);

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      id: 'a',
      source: 'a.md',
      title: 'Refunds',
      heading: 'Decision',
    });
    expect(hits[0]?.score).toBe(Math.round((hits[0]?.score ?? 0) * 1000) / 1000);
  });
  it('finds nothing when no passage is similar enough', async () => {
    expect(await make({ minScore: 0.9 }).search('zebra giraffe', 5)).toEqual([]);
  });
  it('builds the index once, also for searches at the same time', async () => {
    const search = make();

    await Promise.all([search.search('refund', 5), search.search('ledger', 5)]);
    await search.search('payment', 5);

    expect(loads).toBe(1);
  });
  it('says it is unavailable when the documents cannot be read, then waits before trying again', async () => {
    let fail = true;
    const search = make({
      load: () => {
        loads += 1;
        return fail ? Promise.reject(new Error('no folder')) : Promise.resolve(chunks);
      },
    });

    await expect(search.search('refund', 5)).rejects.toBeInstanceOf(DocsUnavailableError);
    fail = false;
    time.now = 29_999;
    await expect(search.search('refund', 5)).rejects.toBeInstanceOf(DocsUnavailableError);
    expect(loads).toBe(1);
    time.now = 30_000;

    expect((await search.search('refund', 5)).map((h) => h.id)).toEqual(['a']);
    expect(loads).toBe(2);
  });
  it('uses the pause it is given', async () => {
    const search = make({
      retryAfterMs: 1_000,
      load: () => {
        loads += 1;
        return Promise.reject(new Error('x'));
      },
    });

    await expect(search.search('q', 5)).rejects.toBeInstanceOf(DocsUnavailableError);
    time.now = 1_000;
    await expect(search.search('q', 5)).rejects.toBeInstanceOf(DocsUnavailableError);

    expect(loads).toBe(2);
  });
  it('says it is unavailable when the provider fails on the question, and works again afterwards', async () => {
    let fail = false;
    const flaky: Embedder = {
      embed: (texts) => (fail ? Promise.reject(new Error('down')) : embedder.embed(texts)),
    };
    const search = make({ embedder: flaky });
    await search.search('refund', 5);

    fail = true;
    await expect(search.search('refund', 5)).rejects.toBeInstanceOf(DocsUnavailableError);
    fail = false;

    expect(await search.search('refund', 5)).toHaveLength(1);
  });
  it('says it is unavailable when the provider answers with nothing', async () => {
    const search = make({
      embedder: { embed: (t) => (t.length === 1 ? Promise.resolve([]) : embedder.embed(t)) },
    });

    await expect(search.search('refund', 5)).rejects.toBeInstanceOf(DocsUnavailableError);
  });
  it('limits the number of passages', async () => {
    const search = make({ minScore: 0 });

    expect(await search.search('refund payment ledger', 1)).toHaveLength(1);
  });
});
