export type TransferStatus = 'created' | 'completed' | 'failed' | 'reversed';
export type TransferEvent = 'complete' | 'fail' | 'reverse';

export class InvalidTransitionError extends Error {}

const transitions: Readonly<
  Record<TransferStatus, Partial<Record<TransferEvent, TransferStatus>>>
> = {
  created: { complete: 'completed', fail: 'failed' },
  completed: { reverse: 'reversed' },
  failed: {},
  reversed: {},
};

export const transition = (status: TransferStatus, event: TransferEvent): TransferStatus => {
  const next = transitions[status][event];
  if (next === undefined) {
    throw new InvalidTransitionError(`cannot ${event} a transfer in status ${status}`);
  }
  return next;
};
