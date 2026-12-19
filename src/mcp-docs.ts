import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { DocsSearch, OpenAiEmbedder, loadChunks } from './modules/knowledge/index.js';
import { createDocsMcpServer } from './modules/knowledge/mcp-server.js';
import { readDocFiles } from './modules/knowledge/loader.js';
import { systemClock } from './shared/clock.js';

/**
 * MCP server (stdio) over the project documents, for coding agents (ADR 0030). Same settings as the
 * service's document search: DOCS_EMBEDDING_BASE_URL, DOCS_EMBEDDING_MODEL, DOCS_DIR, DOCS_MIN_SCORE.
 * Standard output belongs to the protocol: everything else goes to standard error.
 *
 *   npm run mcp:docs
 */
const config = loadConfig({
  MONGODB_URI: 'unused',
  PSP_WEBHOOK_SECRET: 'mcp-only-not-a-secret',
  AUTH_JWT_SECRET: 'mcp-only-not-a-secret-mcp-only-not-a-secret',
  ...process.env,
});
if (config.docs === undefined) {
  process.stderr.write(
    'No embedding model configured. Set DOCS_EMBEDDING_BASE_URL and DOCS_EMBEDDING_MODEL.\n',
  );
  process.exit(2);
}
const { dir, embedding, minScore } = config.docs;
const server = createDocsMcpServer({
  search: new DocsSearch({
    load: () => loadChunks(dir),
    embedder: new OpenAiEmbedder(embedding),
    clock: systemClock,
    minScore,
  }),
  files: () => readDocFiles(dir),
});
await server.connect(new StdioServerTransport());
