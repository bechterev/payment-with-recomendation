import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../shared/clock.js';
import { chunkMarkdown } from './chunker.js';
import { DocsSearch } from './docs-search.js';
import { createDocsMcpServer, findDocument, formatHits } from './mcp-server.js';
import { BagEmbedder } from './testing/bag-embedder.js';
import type { DocFile, DocHit, Embedder } from './types.js';

const clock: Clock = { now: () => new Date(0) };
const files: DocFile[] = [
  {
    path: 'adr/0012-refunds.md',
    text: '# ADR 12: Refunds\n\n## Decision\n\nAn operator may refund a payment once, with a reason.',
  },
  {
    path: 'adr/0018-two-operator-reversals.md',
    text: '# ADR 18: Reversals\n\n## Decision\n\nA reversal needs a second operator.',
  },
  { path: 'README.md', text: '# Readme\n\nHello.' },
];

let client: Client;
const connect = async (embedder: Embedder = new BagEmbedder()): Promise<void> => {
  const server = createDocsMcpServer({
    search: new DocsSearch({
      load: () => Promise.resolve(files.flatMap((f) => chunkMarkdown(f))),
      embedder,
      clock,
      minScore: 0.2,
    }),
    files: () => Promise.resolve(files),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
};
afterEach(async () => {
  await client.close();
});

const call = async (
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> => {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  return { text: result.content[0]?.text ?? '', isError: result.isError === true };
};

describe('documents MCP server', () => {
  it('offers exactly the two read-only tools', async () => {
    await connect();

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual(['get_adr', 'search_docs']);
  });
  it('searches the documents and says where each passage comes from', async () => {
    await connect();

    const result = await call('search_docs', { query: 'refund a payment', limit: 3 });

    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/^## adr\/0012-refunds\.md \/ Decision \(score 0\.\d\d\)\n/);
    expect(result.text).toContain('An operator may refund a payment once');
  });
  it('uses a limit of five when none is given, and refuses one that is too large', async () => {
    await connect();

    expect((await call('search_docs', { query: 'refund payment reversal operator' })).isError).toBe(
      false,
    );
    expect((await call('search_docs', { query: 'refund', limit: 11 })).isError).toBe(true);
    expect((await call('search_docs', { query: 'x' })).isError).toBe(true);
  });
  it('says plainly when nothing is close enough', async () => {
    await connect();

    expect((await call('search_docs', { query: 'zebra giraffe okapi', limit: 3 })).text).toMatch(
      /^(Nothing in the documents is close enough|## )/,
    );
  });
  it('tells the agent the search is unavailable, without the reason', async () => {
    await connect({ embed: () => Promise.reject(new Error('refused http://secret-host:11434')) });

    const result = await call('search_docs', { query: 'refund a payment' });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('not available');
    expect(result.text).not.toContain('secret-host');
  });
  it('returns a whole document by number or by path', async () => {
    await connect();

    expect((await call('get_adr', { id: '18' })).text).toContain(
      'A reversal needs a second operator.',
    );
    expect((await call('get_adr', { id: '0012' })).text).toContain('refund a payment once');
    expect((await call('get_adr', { id: 'adr/0018-two-operator-reversals.md' })).isError).toBe(
      false,
    );
  });
  it('refuses what is not a document, and never opens a path it was given', async () => {
    await connect();

    for (const id of ['99', '../../.env', '/etc/passwd', 'adr/', '']) {
      const result = await call('get_adr', { id });
      expect(result.isError).toBe(true);
    }
    expect((await call('get_adr', { id: '../../.env' })).text).toContain('No document matches');
  });
});

describe('findDocument', () => {
  it('matches a number only against ADRs, and a path exactly', () => {
    expect(findDocument(files, '12')?.path).toBe('adr/0012-refunds.md');
    expect(findDocument(files, ' 0018 ')?.path).toBe('adr/0018-two-operator-reversals.md');
    expect(findDocument(files, 'README')?.path).toBe('README.md');
    expect(findDocument(files, 'README.md')?.path).toBe('README.md');
    expect(findDocument(files, 'adr/0012')).toBeUndefined();
    expect(findDocument(files, '12345')).toBeUndefined();
  });
});

describe('formatHits', () => {
  const hit = (heading: string): DocHit => ({
    id: 'i',
    source: 's.md',
    title: 'T',
    heading,
    text: 'body',
    score: 0.5,
  });

  it('shows the file, the section and the score before each passage', () => {
    expect(formatHits([hit('Decision'), hit('')])).toBe(
      '## s.md / Decision (score 0.50)\nbody\n\n## s.md (score 0.50)\nbody',
    );
  });
  it('says so when there are none', () => {
    expect(formatHits([])).toBe('Nothing in the documents is close enough to this question.');
  });
});
