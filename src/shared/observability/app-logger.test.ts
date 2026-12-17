import { Logger } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { Clock } from '../clock.js';
import { AppLogger } from './app-logger.js';
import { withRequestId } from './request-context.js';

const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };
const lines: string[] = [];
const logger = new AppLogger((line) => lines.push(line), clock);
const last = (): Record<string, unknown> =>
  JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;

describe('AppLogger', () => {
  it('writes one JSON object per call, in the shape of the request lines', () => {
    lines.length = 0;

    logger.log('listening on :3000', 'Bootstrap');

    expect(lines).toHaveLength(1);
    expect(last()).toEqual({
      ts: '2026-01-01T00:00:00.000Z',
      level: 'info',
      msg: 'listening on :3000',
      context: 'Bootstrap',
    });
  });
  it('adds the id of the request being handled, also after an await', async () => {
    lines.length = 0;

    await withRequestId('req-12345678', async () => {
      await Promise.resolve();
      logger.log('assistant run', 'Assistant');
    });
    logger.log('outside any request', 'Assistant');

    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ requestId: 'req-12345678' });
    expect(JSON.parse(lines[1] ?? '{}')).not.toHaveProperty('requestId');
  });
  it('keeps two requests apart when they run at the same time', async () => {
    lines.length = 0;
    const run = (id: string): Promise<void> =>
      withRequestId(id, async () => {
        await new Promise((resolve) => setTimeout(resolve, id === 'req-aaaaaaaa' ? 5 : 1));
        logger.log(`for ${id}`);
      });

    await Promise.all([run('req-aaaaaaaa'), run('req-bbbbbbbb')]);

    const seen = lines.map((l) => JSON.parse(l) as { msg: string; requestId: string });
    expect(seen.every((l) => l.msg === `for ${l.requestId}`)).toBe(true);
    expect(seen).toHaveLength(2);
  });
  it('keeps the stack of an error, shortened, and its context', () => {
    logger.error(
      'boom',
      `Error: boom\n${'    at x (y.ts:1:1)\n'.repeat(1000)}`,
      'ExceptionsHandler',
    );

    const line = last();
    expect(line).toMatchObject({ level: 'error', msg: 'boom', context: 'ExceptionsHandler' });
    expect(String(line['stack']).length).toBeLessThanOrEqual(2000);
  });
  it('never logs the message of an error, only its name and where it happened', () => {
    const boom = new Error('duplicate key { account: "DE89 3704 0044 0532 0130 00" }');

    logger.error(boom.stack, 'ExceptionsHandler');
    expect(lines.at(-1)).not.toContain('DE89');
    expect(lines.at(-1)).not.toContain('duplicate key');
    expect(last()).toMatchObject({ level: 'error', context: 'ExceptionsHandler' });
    expect(String(last()['msg'])).toMatch(/^Error\n\s+at /);

    logger.error('failed', boom.stack, 'ExceptionsHandler');
    expect(lines.at(-1)).not.toContain('DE89');
    expect(String(last()['stack'])).toMatch(/^Error\n\s+at /);
  });
  it('does not add a stack to an ordinary line', () => {
    logger.log('hello', 'looks like a stack\n    at x (y.ts:1:1)', 'Assistant');

    expect(last()).not.toHaveProperty('stack');
  });
  it('has no stack when an error call carries only a context', () => {
    logger.error('boom', 'Assistant');

    expect(last()).toMatchObject({ context: 'Assistant' });
    expect(last()).not.toHaveProperty('stack');
  });
  it('turns objects into text and cannot be tricked by line breaks in a message', () => {
    logger.log({ a: 1 });
    expect(last()['msg']).toBe('{"a":1}');

    lines.length = 0;
    logger.warn('first\n{"level":"info","msg":"forged"}');
    expect(lines).toHaveLength(1);
    expect(last()).toMatchObject({ level: 'warn' });
  });
  it('copes with a message that is not text at all', () => {
    logger.log(undefined);
    expect(last()['msg']).toBe('undefined');

    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    logger.log(circular);
    expect(last()['msg']).toBe('[unserializable]');
  });
  it('cuts a very long message', () => {
    logger.log('x'.repeat(5000));

    expect(String(last()['msg']).length).toBe(2000);
  });
  it('skips levels that are not enabled', () => {
    lines.length = 0;
    const quiet = new AppLogger((line) => lines.push(line), clock, ['error']);

    quiet.log('hidden');
    quiet.debug('hidden');
    quiet.error('shown');

    expect(lines).toHaveLength(1);
  });
  it('works as the logger Nest classes use', () => {
    lines.length = 0;
    Logger.overrideLogger(logger);

    new Logger('Assistant').log('assistant run user=alice');

    Logger.overrideLogger(false);
    expect(last()).toMatchObject({ context: 'Assistant', msg: 'assistant run user=alice' });
  });
});
