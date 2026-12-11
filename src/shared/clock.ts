export interface Clock {
  now(): Date;
}
export const systemClock: Clock = {
  now: () => new Date(), // eslint-disable-line no-restricted-syntax -- единственное место
};
