import { z } from 'zod';
import type { ModelConfig } from './modules/assistant/index.js';

/** docker-compose style `VAR=` means "not set". */
const optional = <T extends z.ZodType>(schema: T): z.ZodType<z.output<T> | undefined> =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const positiveInt = z.coerce.number().int().min(1);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default('payment_ai'),
  PSP_WEBHOOK_SECRET: z.string().min(16),
  ASSISTANT_PROVIDER: optional(z.enum(['disabled', 'openai-compatible', 'anthropic', 'http'])),
  ASSISTANT_MODEL: optional(z.string().min(1)),
  ASSISTANT_BASE_URL: optional(z.string().min(1)),
  ASSISTANT_API_KEY: optional(z.string().min(1)),
  ASSISTANT_ANTHROPIC_VERSION: optional(z.string().min(1)),
  ASSISTANT_REQUESTS_PER_MINUTE: optional(positiveInt),
  ASSISTANT_TOKENS_PER_DAY: optional(positiveInt),
});
type Env = z.output<typeof envSchema>;

export interface AppConfig {
  readonly port: number;
  readonly mongoUri: string;
  readonly mongoDb: string;
  readonly pspWebhookSecret: string;
  readonly assistant: {
    /** Undefined = the assistant is switched off and its routes do not exist. */
    readonly model: ModelConfig | undefined;
    readonly options: { readonly requestsPerMinute?: number; readonly tokensPerDay?: number };
  };
}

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
  const keyOption = apiKey === undefined ? {} : { apiKey };
  if (baseUrl !== undefined) checkUrl(baseUrl, apiKey !== undefined, problems);
  switch (provider) {
    case 'openai-compatible': {
      const ok = [need('ASSISTANT_BASE_URL', baseUrl), need('ASSISTANT_MODEL', model)];
      return ok.every(Boolean) && baseUrl !== undefined && model !== undefined
        ? { provider, baseUrl, model, ...keyOption }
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
  if (problems.length > 0) throw new Error(`Invalid environment: ${problems.join('; ')}`);
  return {
    port: data.PORT,
    mongoUri: data.MONGODB_URI,
    mongoDb: data.MONGODB_DB,
    pspWebhookSecret: data.PSP_WEBHOOK_SECRET,
    assistant: {
      model,
      options: {
        ...(data.ASSISTANT_REQUESTS_PER_MINUTE === undefined
          ? {}
          : { requestsPerMinute: data.ASSISTANT_REQUESTS_PER_MINUTE }),
        ...(data.ASSISTANT_TOKENS_PER_DAY === undefined
          ? {}
          : { tokensPerDay: data.ASSISTANT_TOKENS_PER_DAY }),
      },
    },
  };
};
