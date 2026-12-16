import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { mongoReadiness } from './readiness.js';

const dbWith = (command: () => Promise<unknown>): Db => ({ command }) as unknown as Db;

describe('mongoReadiness', () => {
  it('is true when the ping succeeds', async () => {
    expect(await mongoReadiness(dbWith(() => Promise.resolve({ ok: 1 })))()).toBe(true);
  });
  it('is false, not an exception, when the ping fails', async () => {
    const down = dbWith(() => Promise.reject(new Error('ECONNREFUSED secret-host:27017')));

    expect(await mongoReadiness(down)()).toBe(false);
  });
  it('asks for a bounded wait', async () => {
    let options: { signal?: AbortSignal } | undefined;
    const db = {
      command: (_cmd: unknown, o: { signal?: AbortSignal }) => {
        options = o;
        return Promise.resolve({ ok: 1 });
      },
    } as unknown as Db;

    await mongoReadiness(db, 1500)();

    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });
});
