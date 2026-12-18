import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadChunks, readDocFiles } from './loader.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'docs-'));
  await mkdir(join(root, 'adr'));
  await mkdir(join(root, 'node_modules'));
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'b.md'), '# B\n\n## Part\n\nbee');
  await writeFile(join(root, 'adr', 'a.md'), '# A\n\n## Part\n\nay');
  await writeFile(join(root, 'notes.txt'), 'not markdown');
  await writeFile(join(root, 'node_modules', 'x.md'), '# X');
  await writeFile(join(root, '.git', 'y.md'), '# Y');
});

describe('document loader', () => {
  it('reads the markdown files in a fixed order, with / in paths, and skips the rest', async () => {
    expect((await readDocFiles(root)).map((f) => f.path)).toEqual(['adr/a.md', 'b.md']);
  });
  it('cuts them into passages', async () => {
    expect((await loadChunks(root)).map((c) => [c.id, c.text])).toEqual([
      ['adr/a.md#part', 'ay'],
      ['b.md#part', 'bee'],
    ]);
  });
  it('refuses a file that is too large', async () => {
    const big = await mkdtemp(join(tmpdir(), 'docs-big-'));
    await writeFile(join(big, 'big.md'), 'x'.repeat(200_001));

    await expect(readDocFiles(big)).rejects.toThrow(/larger/);
  });
  it('refuses a folder with too many documents', async () => {
    const many = await mkdtemp(join(tmpdir(), 'docs-many-'));
    for (let i = 0; i < 501; i += 1) await writeFile(join(many, `${String(i)}.md`), '# t');

    await expect(readDocFiles(many)).rejects.toThrow(/more than 500/);
  });
  it('fails for a folder that is not there', async () => {
    await expect(readDocFiles(join(root, 'missing'))).rejects.toThrow();
  });
});
