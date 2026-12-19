# 0030. A read-only MCP server over the documents, for coding agents

Status: accepted. Builds on 0029.

## Context

The decisions of this project live in the ADRs. An agent that changes the code needs to know why
something is the way it is (why two operators, why a hold, why a rule weighs what it does) before it
"improves" it. Reading every file is slow and costs context; grepping misses questions asked in other
words. The search of 0029 already finds passages by meaning, but only behind an operator's HTTP route.

## Decision

- `npm run mcp:docs` (or the `payment-docs` entry of `.mcp.json`) starts a Model Context Protocol server
  on standard input and output. Two tools, both read-only:
  - `search_docs(query, limit)`: the passages that best match, each with file, section and score; says
    plainly when nothing is close enough (the same `DOCS_MIN_SCORE`).
  - `get_adr(id)`: a whole document, by number (`18`, `0018`) or by path (`adr/0018-two-operator-reversals`).
- It reuses `DocsSearch` and the document reader of 0029, with the same settings (`DOCS_*` in `.env`).
  Search needs the embedding model; `get_adr` does not.
- **Where it runs.** On the developer's machine, started by the agent's own tool for the length of the
  session. It is not part of the service, opens no port, and has no authentication because it has no
  network surface: whoever can start it can already read the repository.
- **What it cannot do.** It knows nothing about users, accounts, tokens or the database. `get_adr` never
  opens a path it was given: the argument is only compared with the list of files that were read, so
  `../../.env` finds nothing. Standard output belongs to the protocol; nothing else is printed there.
  A failing embedding provider gives the agent a generic "not available", never a host or a body.

## Why not more

- **Tools that move money, or read cases and assessments.** Never the first (the assistant has none either:
  confirmation is the user's own request). The second would need authentication, the operator role and an
  audit trail; nobody needs it yet, operators have HTTP.
- **Streamable HTTP transport.** Only needed when the server is shared. Local stdio is simpler and safer.
- **LangGraph or another orchestration framework.** The assistant's own loop has limits and tests that an
  extra framework would have to be fitted around; nothing here has a graph.

## Limits

- The search index is built when the first search arrives and kept until the process ends: an ADR edited
  during a session is found by `get_adr` at once, by `search_docs` after a restart.
- `npm run mcp:docs` prints npm's own header on standard output and so breaks the protocol; start it with
  `npm run --silent mcp:docs` or as in `.mcp.json`.
- Only markdown under `DOCS_DIR`; the code itself is not searched.
