import type { Clock } from '../../../shared/clock.js';

/** Controllable clock: time only moves when the test says so. */
export class TestClock implements Clock {
  constructor(private ms = 1_700_000_000_000) {}
  now(): Date {
    return new Date(this.ms);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}
