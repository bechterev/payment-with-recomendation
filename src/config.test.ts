import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({ MONGODB_URI: 'mongodb://localhost:27017' })).toEqual({
      port: 3000,
      mongoUri: 'mongodb://localhost:27017',
      mongoDb: 'payment_ai',
    });
  });
  it('reads explicit values', () => {
    expect(loadConfig({ PORT: '8080', MONGODB_URI: 'mongodb://h', MONGODB_DB: 'x' })).toEqual({
      port: 8080,
      mongoUri: 'mongodb://h',
      mongoDb: 'x',
    });
  });
  it('fails fast and names the bad variables', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT.*MONGODB_URI|MONGODB_URI.*PORT/);
  });
});
