import type { DocChunk, DocFile } from './types.js';

export const MAX_CHUNK_CHARS = 1_500;

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Pieces no longer than `max`: whole lines where possible, a line that is too long is cut hard. */
const pieces = (paragraph: string, max: number): string[] => {
  const out: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') out.push(current);
    current = '';
  };
  for (const line of paragraph.split('\n')) {
    for (let at = 0; at === 0 || at < line.length; at += max) {
      const piece = line.slice(at, at + max);
      if (current !== '' && current.length + 1 + piece.length > max) flush();
      current = current === '' ? piece : `${current}\n${piece}`;
    }
  }
  flush();
  return out;
};

/**
 * Cuts text that is too long at paragraph borders, a paragraph that is too long at line borders (a list
 * without blank lines is one paragraph), and only a line that is too long in the middle.
 */
const split = (text: string, max: number): string[] => {
  const parts: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') parts.push(current);
    current = '';
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    for (const piece of pieces(paragraph, max)) {
      if (current !== '' && current.length + 2 + piece.length > max) flush();
      current = current === '' ? piece : `${current}\n\n${piece}`;
    }
  }
  flush();
  return parts;
};

/**
 * Cuts a markdown file into passages by its `##` and `###` sections (headings inside code blocks do not
 * count), and long sections further at paragraph borders. Empty sections give nothing.
 */
export const chunkMarkdown = (file: DocFile, maxChars = MAX_CHUNK_CHARS): DocChunk[] => {
  const lines = file.text.split(/\r?\n/);
  const fallbackTitle = file.path.replace(/^.*\//, '').replace(/\.md$/, '');
  let title = fallbackTitle;
  let heading = '';
  let body: string[] = [];
  let fenced = false;
  const chunks: DocChunk[] = [];
  const seen = new Map<string, number>();

  const close = (): void => {
    const text = body.join('\n').trim();
    body = [];
    const base = `${file.path}#${slug(heading)}`;
    for (const part of split(text, maxChars)) {
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      chunks.push({
        id: n === 0 ? base : `${base}:${String(n)}`,
        source: file.path,
        title,
        heading,
        text: part,
      });
    }
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (h === null) {
      body.push(line);
    } else if (h[1] === '#' && title === fallbackTitle) {
      close();
      title = h[2] ?? fallbackTitle;
      heading = '';
    } else {
      close();
      heading = h[2] ?? '';
    }
  }
  close();
  return chunks;
};

/** What is embedded: the passage with where it comes from, so a bare "Decision" still means something. */
export const embeddingText = (chunk: DocChunk): string =>
  `${chunk.title}${chunk.heading === '' ? '' : ` / ${chunk.heading}`}\n${chunk.text}`;
