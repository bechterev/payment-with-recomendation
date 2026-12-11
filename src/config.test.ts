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
    ).toEqual({ port: 8080, mongoUri: 'mongodb://h', mongoDb: 'x', pspWebhookSecret: secret });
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
});
