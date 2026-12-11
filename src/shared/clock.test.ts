import { expect, it } from 'vitest';
import { systemClock } from './clock.js';

it('systemClock returns a Date', () => {
  expect(systemClock.now()).toBeInstanceOf(Date);
});
