import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default('payment_ai'),
  PSP_WEBHOOK_SECRET: z.string().min(16),
});

export interface AppConfig {
  readonly port: number;
  readonly mongoUri: string;
  readonly mongoDb: string;
  readonly pspWebhookSecret: string;
}

/** Validates the environment once at startup; fails fast with a readable message. */
export const loadConfig = (env: Readonly<Record<string, string | undefined>>): AppConfig => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${problems}`);
  }
  return {
    port: parsed.data.PORT,
    mongoUri: parsed.data.MONGODB_URI,
    mongoDb: parsed.data.MONGODB_DB,
    pspWebhookSecret: parsed.data.PSP_WEBHOOK_SECRET,
  };
};
