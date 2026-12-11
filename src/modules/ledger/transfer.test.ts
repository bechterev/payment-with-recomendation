import { describe, expect, it } from 'vitest';
import {
  InvalidTransitionError,
  transition,
  type TransferEvent,
  type TransferStatus,
} from './transfer.js';

const statuses: TransferStatus[] = ['created', 'completed', 'failed', 'reversed'];
const events: TransferEvent[] = ['complete', 'fail', 'reverse'];
const allowed: Record<string, TransferStatus> = {
  'created:complete': 'completed',
  'created:fail': 'failed',
  'completed:reverse': 'reversed',
};

describe('transfer state machine', () => {
  for (const s of statuses) {
    for (const e of events) {
      const key = `${s}:${e}`;
      const expected = allowed[key];
      if (expected) {
        it(`${key} -> ${expected}`, () => {
          expect(transition(s, e)).toBe(expected);
        });
      } else {
        it(`${key} is rejected`, () => {
          expect(() => transition(s, e)).toThrow(InvalidTransitionError);
        });
      }
    }
  }
});
