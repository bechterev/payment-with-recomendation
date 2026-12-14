/** Valid public account numbers (check digits included) for tests. */
export const N = {
  alice: '100000000093',
  aliceUsd: '200000000088',
  aliceTwo: '300000000083',
  bob: '999999999951',
  mallory: '500000000073',
  /** Valid, but nobody owns it. */
  nobody: '400000000078',
  /** `bob` with two neighbouring digits swapped: the check digits no longer match. */
  bobTypo: '999999999915',
} as const;
