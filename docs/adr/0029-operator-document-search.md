# 0029. Operator document search (RAG, retrieval only)

Status: accepted.

## Context

Operators meet rules that were decided in the ADRs: why a reversal needs two people, what a hold
allowance is, what a risk reason means. Today they ask a developer or grep a folder. A language model
that answers from memory would invent policy; one that answers from the documents still needs a
trustworthy way to find them. Fraud scoring is a different problem (0027) and does not use this.

## Decision

- **Retrieval only.** `GET /operator/docs/search?q=&limit=` returns the passages that best match the
  question, each with its file, the document title, the section and a similarity score. No model writes an
  answer. A person reads the source: nothing is made up, and a wrong hit is visibly wrong.
- **Passages.** Markdown files under `DOCS_DIR` (default `docs`; hidden and `node_modules` folders are
  skipped, at most 500 files of 200 KB) are cut by their `##` / `###` sections and, when long, at paragraph
  borders (1500 characters). Headings inside code blocks do not count. A passage is embedded together with
  its document title and section so that a bare "Decision" still means something.
- **Embeddings** come from any OpenAI-compatible `POST {DOCS_EMBEDDING_BASE_URL}/embeddings`
  (Ollama, vLLM, OpenAI) with `DOCS_EMBEDDING_MODEL`. The feature exists only when both are set. A key
  needs https unless the host is local, as for the assistant.
- **Index in memory.** About a hundred and fifty passages are compared by cosine similarity on every
  search; no vector database. The index is built on the first search (once, also for simultaneous
  searches) and kept until restart, so a changed document needs a restart. A failed build is not retried for
  30 seconds, so a provider that is down is not hammered; searches answer 503 `docs_unavailable`
  meanwhile, and the answer never says why (hosts and bodies stay in the log).
- **Nothing shown below `DOCS_MIN_SCORE`** (default 0.3). The right value depends on the embedding model;
  `npm run docs:eval` asks 21 golden questions (two have no answer in the documents), prints where the
  right file came for each, and fails below `DOCS_EVAL_MIN_HIT3` (default 0.8) of answers in the top three.
  Tune the minimum so that the unanswerable questions show nothing and the answerable ones still hit.
- Operators only, rate rule `docs` 30 per minute (each search is a call to the provider).

## Why not

- **Lexical search (BM25) first.** It was offered and the embedding path was chosen: operators phrase
  questions in their own words, not the ADR's. The `Embedder` port keeps the model replaceable, and a lexical
  fallback can sit behind the same `DocsSearch`.
- **Generated answers.** Wanted later perhaps, but they need a token budget, a test for invented answers and
  a clear "I do not know"; none of that is needed to make the documents findable.

## Limits

- Only the project's markdown is searched: no runbooks exist yet, no wiki, no tickets.
- Rebuilt per process start: each restart pays for embedding every passage once.
- Similarity says "about the same topic", not "answers the question"; the score is a hint, not a promise.
- The golden questions were written by the same people who wrote the ADRs; real operators' failed searches
  should be added to them.
