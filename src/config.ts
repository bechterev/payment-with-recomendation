import { z } from 'zod';
import { MIN_SECRET_LENGTH } from './shared/auth/jwt.js';
import {
  DEFAULT_ASSISTANT_OPTIONS,
  DEFAULT_LIMITS,
  type AgentLimits,
  type ModelConfig,
} from './modules/assistant/index.js';

/** docker-compose style `VAR=` means "not set". */
const optional = <T extends z.ZodType>(schema: T): z.ZodType<z.output<T> | undefined> =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const positiveInt = z.coerce.number().int().min(1);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default('payment_ai'),
  PSP_WEBHOOK_SECRET: z.string().min(16),
  AUTH_JWT_SECRET: z.string().min(MIN_SECRET_LENGTH),
  /** Secrets that were current before a rotation, comma separated; tokens signed with them still work. */
  AUTH_JWT_PREVIOUS_SECRETS: optional(z.string().min(1)),
  AUTH_JWT_ISSUER: optional(z.string().min(1).max(128)),
  AUTH_JWT_AUDIENCE: optional(z.string().min(1).max(128)),
  /** Seconds that money from a provider top-up cannot be spent (0 = no hold). At most 30 days. */
  FUNDS_HOLD_SECONDS: optional(z.coerce.number().int().min(0).max(2_592_000)),
  /** Minor units of money on hold that may be spent anyway, per wallet (0 = none), ADR 0019. */
  FUNDS_HOLD_ALLOWANCE_MINOR: optional(z.string().regex(/^\d{1,18}$/)),
  ASSISTANT_PROVIDER: optional(z.enum(['disabled', 'openai-compatible', 'anthropic', 'http'])),
  ASSISTANT_MODEL: optional(z.string().min(1)),
  ASSISTANT_BASE_URL: optional(z.string().min(1)),
  ASSISTANT_API_KEY: optional(z.string().min(1)),
  ASSISTANT_REASONING_EFFORT: optional(z.string().regex(/^[a-z]{1,16}$/)),
  ASSISTANT_ANTHROPIC_VERSION: optional(z.string().min(1)),
  ASSISTANT_REQUESTS_PER_MINUTE: optional(positiveInt),
  ASSISTANT_TOKENS_PER_DAY: optional(positiveInt),
  ASSISTANT_DRAFT_TTL_SECONDS: optional(positiveInt),
  ASSISTANT_MAX_STEPS: optional(positiveInt),
  ASSISTANT_MAX_TOOL_CALLS: optional(positiveInt),
  ASSISTANT_MAX_DUPLICATE_CALLS: optional(positiveInt),
  ASSISTANT_MAX_INPUT_TOKENS: optional(positiveInt),
  ASSISTANT_MAX_OUTPUT_TOKENS: optional(positiveInt),
  ASSISTANT_MAX_TOTAL_TOKENS: optional(positiveInt),
  ASSISTANT_TOOL_TIMEOUT_MS: optional(positiveInt),
  ASSISTANT_MODEL_TIMEOUT_MS: optional(positiveInt),
  ASSISTANT_MAX_TOOL_RESULT_CHARS: optional(positiveInt),
});
type Env = z.output<typeof envSchema>;

export interface AppConfig {
  readonly port: number;
  readonly mongoUri: string;
  readonly mongoDb: string;
  readonly pspWebhookSecret: string;
  /** How bearer tokens are verified (HS256, see ADR 0011). */
  readonly auth: {
    readonly secret: string;
    /** Secrets from before a rotation: tokens signed with them are still accepted (ADR 0020). */
    readonly previousSecrets: readonly string[];
    readonly issuer: string;
    readonly audience: string;
  };
  /** How long money from a provider top-up cannot be spent, in seconds (0 = no hold, see ADR 0017). */
  readonly fundsHoldSeconds: number;
  /** Money on hold that a wallet may spend anyway, in minor units (0 = none, see ADR 0019). */
  readonly fundsHoldAllowanceMinor: bigint;
  readonly assistant: {
    /** Undefined = the assistant is switched off and its routes do not exist. */
    readonly model: ModelConfig | undefined;
    readonly options: {
      readonly requestsPerMinute?: number;
      readonly tokensPerDay?: number;
      readonly draftTtlMs?: number;
      readonly limits?: Partial<AgentLimits>;
    };
  };
}

const LIMIT_VARIABLES = {
  maxSteps: 'ASSISTANT_MAX_STEPS',
  maxToolCalls: 'ASSISTANT_MAX_TOOL_CALLS',
  maxDuplicateCalls: 'ASSISTANT_MAX_DUPLICATE_CALLS',
  maxInputTokens: 'ASSISTANT_MAX_INPUT_TOKENS',
  maxOutputTokens: 'ASSISTANT_MAX_OUTPUT_TOKENS',
  maxTotalTokens: 'ASSISTANT_MAX_TOTAL_TOKENS',
  toolTimeoutMs: 'ASSISTANT_TOOL_TIMEOUT_MS',
  modelTimeoutMs: 'ASSISTANT_MODEL_TIMEOUT_MS',
  maxToolResultChars: 'ASSISTANT_MAX_TOOL_RESULT_CHARS',
} as const satisfies Record<keyof AgentLimits, keyof Env>;

const buildLimits = (env: Env): Partial<AgentLimits> => {
  const limits: { -readonly [K in keyof AgentLimits]?: number } = {};
  for (const key of Object.keys(LIMIT_VARIABLES) as (keyof AgentLimits)[]) {
    const value = env[LIMIT_VARIABLES[key]];
    if (value !== undefined) limits[key] = value;
  }
  return limits;
};

/** Settings that contradict each other would make every request fail or the daily budget meaningless. */
const checkConsistency = (env: Env, limits: Partial<AgentLimits>, problems: string[]): void => {
  const total = limits.maxTotalTokens ?? DEFAULT_LIMITS.maxTotalTokens;
  const output = limits.maxOutputTokens ?? DEFAULT_LIMITS.maxOutputTokens;
  const input = limits.maxInputTokens ?? DEFAULT_LIMITS.maxInputTokens;
  const perDay = env.ASSISTANT_TOKENS_PER_DAY ?? DEFAULT_ASSISTANT_OPTIONS.tokensPerDay;
  if (output > total)
    problems.push('ASSISTANT_MAX_OUTPUT_TOKENS: must not exceed ASSISTANT_MAX_TOTAL_TOKENS');
  if (input > total)
    problems.push('ASSISTANT_MAX_INPUT_TOKENS: must not exceed ASSISTANT_MAX_TOTAL_TOKENS');
  // Each request reserves its whole budget up front (ADR 0007): a smaller day could never serve one.
  if (perDay < total)
    problems.push('ASSISTANT_TOKENS_PER_DAY: must be at least ASSISTANT_MAX_TOTAL_TOKENS');
};

const isLocalHost = (host: string): boolean =>
  host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');

/** Only http(s) URLs; a key never travels in clear text to a remote host. */
const checkUrl = (value: string, hasKey: boolean, problems: string[]): void => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    problems.push('ASSISTANT_BASE_URL: must be a URL');
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    problems.push('ASSISTANT_BASE_URL: must start with http:// or https://');
  } else if (hasKey && url.protocol === 'http:' && !isLocalHost(url.hostname)) {
    problems.push(
      'ASSISTANT_BASE_URL: an API key requires https (plain http is allowed only for localhost)',
    );
  }
};

const buildModel = (env: Env, problems: string[]): ModelConfig | undefined => {
  const { ASSISTANT_PROVIDER: provider, ASSISTANT_MODEL: model, ASSISTANT_BASE_URL: baseUrl } = env;
  const apiKey = env.ASSISTANT_API_KEY;
  const need = (name: string, value: string | undefined): value is string => {
    if (value === undefined)
      problems.push(`${name}: required for ASSISTANT_PROVIDER=${provider ?? ''}`);
    return value !== undefined;
  };
  if (provider === undefined || provider === 'disabled') return undefined;
  if (env.ASSISTANT_REASONING_EFFORT !== undefined && provider !== 'openai-compatible') {
    problems.push(
      'ASSISTANT_REASONING_EFFORT: only supported with ASSISTANT_PROVIDER=openai-compatible',
    );
  }
  const keyOption = apiKey === undefined ? {} : { apiKey };
  if (baseUrl !== undefined) checkUrl(baseUrl, apiKey !== undefined, problems);
  switch (provider) {
    case 'openai-compatible': {
      const ok = [need('ASSISTANT_BASE_URL', baseUrl), need('ASSISTANT_MODEL', model)];
      return ok.every(Boolean) && baseUrl !== undefined && model !== undefined
        ? {
            provider,
            baseUrl,
            model,
            ...keyOption,
            ...(env.ASSISTANT_REASONING_EFFORT === undefined
              ? {}
              : { reasoningEffort: env.ASSISTANT_REASONING_EFFORT }),
          }
        : undefined;
    }
    case 'anthropic': {
      const ok = [need('ASSISTANT_MODEL', model), need('ASSISTANT_API_KEY', apiKey)];
      return ok.every(Boolean) && model !== undefined && apiKey !== undefined
        ? {
            provider,
            model,
            apiKey,
            ...(baseUrl === undefined ? {} : { baseUrl }),
            ...(env.ASSISTANT_ANTHROPIC_VERSION === undefined
              ? {}
              : { anthropicVersion: env.ASSISTANT_ANTHROPIC_VERSION }),
          }
        : undefined;
    }
    case 'http':
      return need('ASSISTANT_BASE_URL', baseUrl) ? { provider, baseUrl, ...keyOption } : undefined;
  }
};

const MAX_PREVIOUS_SECRETS = 3;

/** `AUTH_JWT_PREVIOUS_SECRETS`: a comma separated list; each as strong as the current secret. */
const buildPreviousSecrets = (
  data: z.output<typeof envSchema>,
  problems: string[],
): readonly string[] => {
  if (data.AUTH_JWT_PREVIOUS_SECRETS === undefined) return [];
  const list = data.AUTH_JWT_PREVIOUS_SECRETS.split(',').map((s) => s.trim());
  const name = 'AUTH_JWT_PREVIOUS_SECRETS';
  if (list.length > MAX_PREVIOUS_SECRETS) {
    problems.push(`${name}: at most ${String(MAX_PREVIOUS_SECRETS)} secrets`);
  }
  if (list.some((s) => s.length < MIN_SECRET_LENGTH)) {
    problems.push(
      `${name}: every secret must have at least ${String(MIN_SECRET_LENGTH)} characters`,
    );
  }
  if (list.includes(data.AUTH_JWT_SECRET)) {
    problems.push(`${name}: must not contain the current AUTH_JWT_SECRET`);
  }
  return list;
};

/** Validates the environment once at startup; fails fast with a readable message. */
export const loadConfig = (env: Readonly<Record<string, string | undefined>>): AppConfig => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${problems}`);
  }
  const data = parsed.data;
  const problems: string[] = [];
  const model = buildModel(data, problems);
  const limits = buildLimits(data);
  checkConsistency(data, limits, problems);
  const previousSecrets = buildPreviousSecrets(data, problems);
  if (problems.length > 0) throw new Error(`Invalid environment: ${problems.join('; ')}`);
  return {
    port: data.PORT,
    mongoUri: data.MONGODB_URI,
    mongoDb: data.MONGODB_DB,
    pspWebhookSecret: data.PSP_WEBHOOK_SECRET,
    auth: {
      secret: data.AUTH_JWT_SECRET,
      previousSecrets,
      issuer: data.AUTH_JWT_ISSUER ?? 'payment-ai',
      audience: data.AUTH_JWT_AUDIENCE ?? 'payment-ai',
    },
    fundsHoldSeconds: data.FUNDS_HOLD_SECONDS ?? 0,
    fundsHoldAllowanceMinor: BigInt(data.FUNDS_HOLD_ALLOWANCE_MINOR ?? '0'),
    assistant: {
      model,
      options: {
        ...(data.ASSISTANT_REQUESTS_PER_MINUTE === undefined
          ? {}
          : { requestsPerMinute: data.ASSISTANT_REQUESTS_PER_MINUTE }),
        ...(data.ASSISTANT_TOKENS_PER_DAY === undefined
          ? {}
          : { tokensPerDay: data.ASSISTANT_TOKENS_PER_DAY }),
        ...(data.ASSISTANT_DRAFT_TTL_SECONDS === undefined
          ? {}
          : { draftTtlMs: data.ASSISTANT_DRAFT_TTL_SECONDS * 1000 }),
        ...(Object.keys(limits).length === 0 ? {} : { limits }),
      },
    },
  };
};
