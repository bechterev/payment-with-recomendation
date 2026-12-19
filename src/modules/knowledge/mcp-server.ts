import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DocsSearch } from './docs-search.js';
import type { DocFile, DocHit } from './types.js';

export interface DocsMcpDeps {
  readonly search: Pick<DocsSearch, 'search'>;
  /** The documents as they are now; read on every `get_adr`, so an edited ADR is seen at once. */
  readonly files: () => Promise<readonly DocFile[]>;
}

const text = (
  value: string,
  isError = false,
): { content: { type: 'text'; text: string }[]; isError?: true } => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true as const } : {}),
});

export const formatHits = (hits: readonly DocHit[]): string =>
  hits.length === 0
    ? 'Nothing in the documents is close enough to this question.'
    : hits
        .map(
          (h) =>
            `## ${h.source}${h.heading === '' ? '' : ` / ${h.heading}`} (score ${h.score.toFixed(2)})\n${h.text}`,
        )
        .join('\n\n');

/**
 * Finds one document by number (`18`, `0018`) or by its path (`adr/0018-two-operator-reversals`, with
 * or without `.md`). Only ever compares against the files that were read: the argument is never a path to open.
 */
export const findDocument = (files: readonly DocFile[], id: string): DocFile | undefined => {
  const wanted = id.trim().replace(/\.md$/, '');
  if (/^\d+$/.test(wanted)) {
    const prefix = `adr/${wanted.padStart(4, '0')}-`;
    return files.find((f) => f.path.startsWith(prefix));
  }
  return files.find((f) => f.path.replace(/\.md$/, '') === wanted);
};

/**
 * A read-only MCP server over the project's own documents, for the agents that work on the code (ADR 0030).
 * It knows nothing about users, tokens or money and opens no file by a name it was given.
 */
export const createDocsMcpServer = (deps: DocsMcpDeps): McpServer => {
  const server = new McpServer({ name: 'payment-docs', version: '1.0.0' });

  server.registerTool(
    'search_docs',
    {
      description:
        'Find passages of the project documents (ADRs) that best match a question, by meaning. Use it to learn why something was decided before changing it.',
      inputSchema: {
        query: z.string().trim().min(2).max(300),
        limit: z.number().int().min(1).max(10).default(5),
      },
    },
    async ({ query, limit }) => {
      try {
        return text(formatHits(await deps.search.search(query, limit)));
      } catch {
        return text(
          'Document search is not available right now (is the embedding model running?).',
          true,
        );
      }
    },
  );

  server.registerTool(
    'get_adr',
    {
      description:
        'Read one whole document, by ADR number (for example 18 or 0018) or by path (adr/0018-two-operator-reversals).',
      inputSchema: { id: z.string().trim().min(1).max(100) },
    },
    async ({ id }) => {
      const found = findDocument(await deps.files(), id);
      return found === undefined
        ? text(`No document matches "${id}". Use search_docs to find the right one.`, true)
        : text(found.text);
    },
  );

  return server;
};
