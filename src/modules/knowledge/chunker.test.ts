import { describe, expect, it } from 'vitest';
import { chunkMarkdown, embeddingText } from './chunker.js';

const file = (text: string, path = 'adr/0001-x.md'): { path: string; text: string } => ({
  path,
  text,
});

describe('chunkMarkdown', () => {
  it('cuts by section and remembers the title and the section of each passage', () => {
    const chunks = chunkMarkdown(
      file(
        '# ADR 1: Ledger\n\nIntro text.\n\n## Context\n\nWhy.\n\n### Detail\n\nMore.\n\n## Decision\n\nWhat.\n',
      ),
    );

    expect(chunks.map((c) => [c.id, c.title, c.heading, c.text])).toEqual([
      ['adr/0001-x.md#', 'ADR 1: Ledger', '', 'Intro text.'],
      ['adr/0001-x.md#context', 'ADR 1: Ledger', 'Context', 'Why.'],
      ['adr/0001-x.md#detail', 'ADR 1: Ledger', 'Detail', 'More.'],
      ['adr/0001-x.md#decision', 'ADR 1: Ledger', 'Decision', 'What.'],
    ]);
    expect(chunks.every((c) => c.source === 'adr/0001-x.md')).toBe(true);
  });
  it('uses the file name when there is no title, and skips empty sections', () => {
    const chunks = chunkMarkdown(file('## Empty\n\n## Full\n\ntext', 'docs/notes.md'));

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ title: 'notes', heading: 'Full', text: 'text' });
  });
  it('does not treat a # line inside a code block as a heading', () => {
    const chunks = chunkMarkdown(
      file('# T\n\n## Run\n\n```sh\n# a comment\n## still code\n```\n\nafter'),
    );

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain('# a comment');
    expect(chunks[0]?.text).toContain('after');
  });
  it('treats a tilde fence as code, too', () => {
    const chunks = chunkMarkdown(file('# T\n\n## A\n\n~~~\n## fake\n~~~\n'));

    expect(chunks.map((c) => c.heading)).toEqual(['A']);
  });
  it('takes the first # line as the title only', () => {
    const chunks = chunkMarkdown(file('# One\n\nx\n\n# Two\n\ny'));

    expect(chunks.map((c) => [c.title, c.heading])).toEqual([
      ['One', ''],
      ['One', 'Two'],
    ]);
  });
  it('cuts a long section at paragraph borders and numbers the parts', () => {
    const para = (c: string): string => c.repeat(40);
    const text = `# T\n\n## S\n\n${para('a')}\n\n${para('b')}\n\n${para('c')}`;

    const chunks = chunkMarkdown(file(text), 50);

    expect(chunks.map((c) => c.id)).toEqual([
      'adr/0001-x.md#s',
      'adr/0001-x.md#s:1',
      'adr/0001-x.md#s:2',
    ]);
    expect(chunks.map((c) => c.text)).toEqual([para('a'), para('b'), para('c')]);
  });
  it('packs short paragraphs together up to the limit', () => {
    const chunks = chunkMarkdown(file('# T\n\n## S\n\none\n\ntwo\n\nthree'), 12);

    expect(chunks.map((c) => c.text)).toEqual(['one\n\ntwo', 'three']);
  });
  it('counts the blank line between paragraphs against the limit', () => {
    const chunks = chunkMarkdown(file('# T\n\n## S\n\none\n\ntwo'), 7);

    expect(chunks.map((c) => c.text)).toEqual(['one', 'two']);
  });
  it('cuts a list without blank lines between its items, never in the middle of an item', () => {
    const items = [
      '- first item of the list',
      '- second item of the list',
      '- third item of the list',
    ];

    const chunks = chunkMarkdown(file(`# T\n\n## S\n\n${items.join('\n')}`), 55);

    expect(chunks.map((c) => c.text)).toEqual([`${items[0] ?? ''}\n${items[1] ?? ''}`, items[2]]);
  });
  it('counts the line break between items against the limit', () => {
    const chunks = chunkMarkdown(file('# T\n\n## S\n\none\ntwo'), 6);

    expect(chunks.map((c) => c.text)).toEqual(['one', 'two']);
  });
  it('still cuts a line that alone is too long', () => {
    const chunks = chunkMarkdown(file(`# T\n\n## S\n\nshort\n${'y'.repeat(120)}`), 50);

    expect(chunks.map((c) => c.text.length)).toEqual([5, 50, 50, 20]);
  });
  it('cuts a paragraph that alone is too long', () => {
    const chunks = chunkMarkdown(file(`# T\n\n## S\n\n${'x'.repeat(250)}`), 100);

    expect(chunks.map((c) => c.text.length)).toEqual([100, 100, 50]);
  });
  it('gives the same section name in two places two ids', () => {
    const chunks = chunkMarkdown(file('# T\n\n## S\n\na\n\n## S\n\nb'));

    expect(new Set(chunks.map((c) => c.id)).size).toBe(2);
  });
  it('reads Windows line endings', () => {
    expect(chunkMarkdown(file('# T\r\n\r\n## S\r\n\r\ntext\r\n'))[0]).toMatchObject({
      heading: 'S',
      text: 'text',
    });
  });
});

describe('embeddingText', () => {
  it('puts the title and the section before the text', () => {
    expect(embeddingText({ id: 'i', source: 's', title: 'T', heading: 'H', text: 'body' })).toBe(
      'T / H\nbody',
    );
    expect(embeddingText({ id: 'i', source: 's', title: 'T', heading: '', text: 'body' })).toBe(
      'T\nbody',
    );
  });
});
