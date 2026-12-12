import type { AgentLimits } from './agent.js';

export interface AssistantOptions {
  /** Overrides of the agent's per-request limits (see DEFAULT_LIMITS). */
  readonly limits: Partial<AgentLimits>;
  /** Per user. */
  readonly requestsPerMinute: number;
  /** Per user, per UTC day. Each request reserves the agent's whole-request token budget up front. */
  readonly tokensPerDay: number;
  /** How long a prepared transfer can be confirmed. */
  readonly draftTtlMs: number;
}

export const DEFAULT_ASSISTANT_OPTIONS: AssistantOptions = {
  limits: {},
  requestsPerMinute: 10,
  tokensPerDay: 100_000,
  draftTtlMs: 10 * 60_000,
};
