/** Provided by the persistence layer: resolves true when the service can do useful work (the database answers). */
export const READINESS_CHECK = Symbol('READINESS_CHECK');
export type ReadinessCheck = () => Promise<boolean>;
