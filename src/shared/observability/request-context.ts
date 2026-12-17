import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestContext {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `work` so that everything it starts (also after awaits) can read this request's id. */
export const withRequestId = <T>(requestId: string, work: () => T): T =>
  storage.run({ requestId }, work);

/** The id of the request being handled, or undefined outside a request (start-up, background work). */
export const currentRequestId = (): string | undefined => storage.getStore()?.requestId;
