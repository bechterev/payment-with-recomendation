import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const secret = 'a-long-enough-secret';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(
      loadConfig({ MONGODB_URI: 'mongodb://localhost:27017', PSP_WEBHOOK_SECRET: secret }),
    ).toEqual({
      port: 3000,
      mongoUri: 'mongodb://localhost:27017',
      mongoDb: 'payment_ai',
      pspWebhookSecret: secret,
      assistant: { model: undefined, options: {} },
    });
  });
  it('reads explicit values', () => {
    expect(
      loadConfig({
        PORT: '8080',
        MONGODB_URI: 'mongodb://h',
        MONGODB_DB: 'x',
        PSP_WEBHOOK_SECRET: secret,
      }),
    ).toMatchObject({
      port: 8080,
      mongoUri: 'mongodb://h',
      mongoDb: 'x',
      pspWebhookSecret: secret,
    });
  });
  it('fails fast and names the bad variables', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT.*MONGODB_URI|MONGODB_URI.*PORT/);
  });
  it('requires the webhook secret and refuses a short one', () => {
    expect(() => loadConfig({ MONGODB_URI: 'mongodb://h' })).toThrow(/PSP_WEBHOOK_SECRET/);
    expect(() => loadConfig({ MONGODB_URI: 'mongodb://h', PSP_WEBHOOK_SECRET: 'short' })).toThrow(
      /PSP_WEBHOOK_SECRET/,
    );
  });

  describe('assistant', () => {
    const base = { MONGODB_URI: 'mongodb://h', PSP_WEBHOOK_SECRET: secret };
    const assistant = (env: Record<string, string>): ReturnType<typeof loadConfig>['assistant'] =>
      loadConfig({ ...base, ...env }).assistant;

    it('is disabled by default and when set to "disabled"', () => {
      expect(assistant({}).model).toBeUndefined();
      expect(assistant({ ASSISTANT_PROVIDER: 'disabled' }).model).toBeUndefined();
    });
    it('configures a local OpenAI-compatible server without a key', () => {
      expect(
        assistant({
          ASSISTANT_PROVIDER: 'openai-compatible',
          ASSISTANT_BASE_URL: 'http://localhost:11434/v1',
          ASSISTANT_MODEL: 'llama3.1',
        }).model,
      ).toEqual({
        provider: 'openai-compatible',
        baseUrl: 'http://localhost:11434/v1',
        model: 'llama3.1',
      });
    });
    it('configures Anthropic with the key and an optional version', () => {
      expect(
        assistant({
          ASSISTANT_PROVIDER: 'anthropic',
          ASSISTANT_MODEL: 'm',
          ASSISTANT_API_KEY: 'key',
          ASSISTANT_ANTHROPIC_VERSION: '2099-01-01',
        }).model,
      ).toEqual({
        provider: 'anthropic',
        model: 'm',
        apiKey: 'key',
        anthropicVersion: '2099-01-01',
      });
    });
    it('configures our own microservice', () => {
      expect(
        assistant({ ASSISTANT_PROVIDER: 'http', ASSISTANT_BASE_URL: 'http://svc:8000/complete' })
          .model,
      ).toEqual({ provider: 'http', baseUrl: 'http://svc:8000/complete' });
    });
    it('reads the per-user limits', () => {
      expect(
        assistant({ ASSISTANT_REQUESTS_PER_MINUTE: '5', ASSISTANT_TOKENS_PER_DAY: '20000' })
          .options,
      ).toEqual({ requestsPerMinute: 5, tokensPerDay: 20000 });
    });
    it.each([
      ['an unknown provider', { ASSISTANT_PROVIDER: 'gpt' }, /ASSISTANT_PROVIDER/],
      [
        'openai-compatible without a model',
        { ASSISTANT_PROVIDER: 'openai-compatible', ASSISTANT_BASE_URL: 'http://h' },
        /ASSISTANT_MODEL/,
      ],
      [
        'openai-compatible without a URL',
        { ASSISTANT_PROVIDER: 'openai-compatible', ASSISTANT_MODEL: 'm' },
        /ASSISTANT_BASE_URL/,
      ],
      [
        'anthropic without a key',
        { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_MODEL: 'm' },
        /ASSISTANT_API_KEY/,
      ],
      [
        'anthropic without a model',
        { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_API_KEY: 'k' },
        /ASSISTANT_MODEL/,
      ],
      ['http without a URL', { ASSISTANT_PROVIDER: 'http' }, /ASSISTANT_BASE_URL/],
      [
        'a URL that is not a URL',
        { ASSISTANT_PROVIDER: 'http', ASSISTANT_BASE_URL: 'nope' },
        /ASSISTANT_BASE_URL/,
      ],
      [
        'a non-http URL scheme',
        { ASSISTANT_PROVIDER: 'http', ASSISTANT_BASE_URL: 'file:///etc/passwd' },
        /ASSISTANT_BASE_URL/,
      ],
      ['a zero limit', { ASSISTANT_REQUESTS_PER_MINUTE: '0' }, /ASSISTANT_REQUESTS_PER_MINUTE/],
      ['a fractional limit', { ASSISTANT_TOKENS_PER_DAY: '1.5' }, /ASSISTANT_TOKENS_PER_DAY/],
    ])('rejects %s', (_name, env, message) => {
      expect(() => assistant(env)).toThrow(message);
    });
    it('refuses to send an API key over plain http to a remote host', () => {
      expect(() =>
        assistant({
          ASSISTANT_PROVIDER: 'openai-compatible',
          ASSISTANT_BASE_URL: 'http://models.example.com/v1',
          ASSISTANT_MODEL: 'm',
          ASSISTANT_API_KEY: 'k',
        }),
      ).toThrow(/https/);
    });
    it.each([
      'http://localhost:11434/v1',
      'http://127.0.0.1:8000/v1',
      'https://models.example.com/v1',
    ])('allows a key to %s', (url) => {
      expect(
        assistant({
          ASSISTANT_PROVIDER: 'openai-compatible',
          ASSISTANT_BASE_URL: url,
          ASSISTANT_MODEL: 'm',
          ASSISTANT_API_KEY: 'k',
        }).model,
      ).toMatchObject({ apiKey: 'k' });
    });
    it('treats empty values like unset ones (docker-compose style)', () => {
      expect(assistant({ ASSISTANT_PROVIDER: '', ASSISTANT_API_KEY: '' }).model).toBeUndefined();
    });
  });
});
