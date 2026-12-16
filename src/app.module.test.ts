import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';
import {
  AssistantModule,
  AssistantMongoModule,
  LanguageModelModule,
} from './modules/assistant/index.js';

const base = {
  MONGODB_URI: 'mongodb://h',
  PSP_WEBHOOK_SECRET: 'a-long-enough-secret',
  AUTH_JWT_SECRET: 'j'.repeat(40),
};
const nameOf = (m: unknown): string => {
  const candidate = m as { module?: { name: string }; name?: string };
  return candidate.module?.name ?? candidate.name ?? '';
};
const moduleNames = (env: Record<string, string>): string[] =>
  (AppModule.register(loadConfig({ ...base, ...env })).imports ?? []).map(nameOf);

describe('AppModule.register: always on', () => {
  it('has authentication and observability whatever else is configured', () => {
    const names = moduleNames({});

    expect(names).toEqual(expect.arrayContaining(['AuthModule', 'ObservabilityModule']));
  });
});

describe('AppModule.register', () => {
  it('leaves the assistant out when no model is configured', () => {
    const names = moduleNames({});

    expect(names).not.toContain(AssistantModule.name);
    expect(names).not.toContain(AssistantMongoModule.name);
    expect(names).not.toContain(LanguageModelModule.name);
  });
  it('adds the assistant with its storage and model when one is configured', () => {
    const names = moduleNames({
      ASSISTANT_PROVIDER: 'openai-compatible',
      ASSISTANT_BASE_URL: 'http://localhost:11434/v1',
      ASSISTANT_MODEL: 'm',
    });

    expect(names).toEqual(
      expect.arrayContaining([
        AssistantModule.name,
        AssistantMongoModule.name,
        LanguageModelModule.name,
      ]),
    );
  });
});
