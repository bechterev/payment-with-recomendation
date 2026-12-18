import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkMarkdown } from './chunker.js';
import type { DocChunk, DocFile } from './types.js';

const MAX_FILES = 500;
const MAX_FILE_BYTES = 200_000;

const walk = async (root: string, dir: string, out: string[]): Promise<void> => {
  const entries = await readdir(join(root, dir), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) await walk(root, path, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(path);
    }
  }
};

/** Reads every `.md` file under `root` (not hidden or `node_modules` folders), in a fixed order. */
export const readDocFiles = async (root: string): Promise<DocFile[]> => {
  const paths: string[] = [];
  await walk(root, '', paths);
  if (paths.length > MAX_FILES)
    throw new Error(`more than ${String(MAX_FILES)} documents in ${root}`);
  const files: DocFile[] = [];
  for (const path of paths) {
    const text = await readFile(join(root, path), 'utf8');
    if (text.length > MAX_FILE_BYTES)
      throw new Error(`${path} is larger than ${String(MAX_FILE_BYTES)} bytes`);
    files.push({ path, text });
  }
  return files;
};

export const loadChunks = async (root: string): Promise<DocChunk[]> =>
  (await readDocFiles(root)).flatMap((file) => chunkMarkdown(file));
