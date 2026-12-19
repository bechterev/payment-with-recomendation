import { generateKeyPair } from './shared/auth/keys.js';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { DEFAULT_RISK_PARAMS } from './modules/transfers/index.js';

const secret = 'a-long-enough-secret';
const jwtSecret = 'j'.repeat(40);

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(
      loadConfig({
        MONGODB_URI: 'mongodb://localhost:27017',
        PSP_WEBHOOK_SECRET: secret,
        AUTH_JWT_SECRET: jwtSecret,
      }),
    ).toEqual({
      port: 3000,
      mongoUri: 'mongodb://localhost:27017',
      mongoDb: 'payment_ai',
      pspWebhookSecret: secret,
      auth: {
        secret: jwtSecret,
        publicKeys: [],
        previousSecrets: [],
        issuer: 'payment-ai',
        audience: 'payment-ai',
      },
      fundsHoldSeconds: 0,
      fundsHoldAllowanceMinor: 0n,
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
        AUTH_JWT_SECRET: jwtSecret,
        AUTH_JWT_ISSUER: 'idp.example',
        AUTH_JWT_AUDIENCE: 'payments-api',
      }),
    ).toMatchObject({
      port: 8080,
      mongoUri: 'mongodb://h',
      mongoDb: 'x',
      pspWebhookSecret: secret,
      auth: { issuer: 'idp.example', audience: 'payments-api' },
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

  describe('key rotation', () => {
    const base = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };
    const old1 = 'old-secret-one-0123456789-abcdefghijklmn';
    const old2 = 'old-secret-two-0123456789-abcdefghijklmn';

    it('has no previous secrets unless configured; an empty value counts as unset', () => {
      expect(loadConfig(base).auth.previousSecrets).toEqual([]);
      expect(loadConfig({ ...base, AUTH_JWT_PREVIOUS_SECRETS: '' }).auth.previousSecrets).toEqual(
        [],
      );
    });
    it('reads a comma separated list, trimming spaces', () => {
      expect(
        loadConfig({ ...base, AUTH_JWT_PREVIOUS_SECRETS: `${old1}, ${old2}` }).auth.previousSecrets,
      ).toEqual([old1, old2]);
    });
    it.each([
      ['a weak secret', 'short'],
      ['an empty entry', `${old1},`],
      ['too many secrets', `${old1},${old2},${old1}x,${old2}x`],
      ['the current secret', jwtSecret],
    ])('refuses %s', (_name, value) => {
      expect(() => loadConfig({ ...base, AUTH_JWT_PREVIOUS_SECRETS: value })).toThrow(
        /AUTH_JWT_PREVIOUS_SECRETS/,
      );
    });
  });

  describe('funds hold', () => {
    const base = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };

    it('is off unless configured, and an empty value counts as unset', () => {
      expect(loadConfig(base).fundsHoldSeconds).toBe(0);
      expect(loadConfig({ ...base, FUNDS_HOLD_SECONDS: '' }).fundsHoldSeconds).toBe(0);
    });
    it('reads the number of seconds, up to thirty days', () => {
      expect(loadConfig({ ...base, FUNDS_HOLD_SECONDS: '86400' }).fundsHoldSeconds).toBe(86_400);
      expect(loadConfig({ ...base, FUNDS_HOLD_SECONDS: '2592000' }).fundsHoldSeconds).toBe(
        2_592_000,
      );
    });
    it('reads the allowance of recent top-up money that may be spent at once (default none)', () => {
      expect(loadConfig(base).fundsHoldAllowanceMinor).toBe(0n);
      expect(loadConfig({ ...base, FUNDS_HOLD_ALLOWANCE_MINOR: '' }).fundsHoldAllowanceMinor).toBe(
        0n,
      );
      expect(
        loadConfig({ ...base, FUNDS_HOLD_ALLOWANCE_MINOR: '5000' }).fundsHoldAllowanceMinor,
      ).toBe(5000n);
    });
    it.each(['-1', '1.5', 'much', '1000000000000000000'])('refuses the allowance %s', (value) => {
      expect(() => loadConfig({ ...base, FUNDS_HOLD_ALLOWANCE_MINOR: value })).toThrow(
        /FUNDS_HOLD_ALLOWANCE_MINOR/,
      );
    });
    it.each(['-1', '1.5', 'a day', '2592001'])('refuses %s', (value) => {
      expect(() => loadConfig({ ...base, FUNDS_HOLD_SECONDS: value })).toThrow(
        /FUNDS_HOLD_SECONDS/,
      );
    });
  });
  describe('KYC limits', () => {
    const base = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };
    const limits =
      '{"none":{"perTransfer":"0","dailySend":"0"},"basic":{"perTransfer":"500","dailySend":"800"},"full":{}}';

    it('limits nobody unless configured; an empty value counts as unset', () => {
      expect(loadConfig(base)).not.toHaveProperty('kycPolicy');
      expect(loadConfig({ ...base, KYC_LIMITS: '' })).not.toHaveProperty('kycPolicy');
    });
    it('reads the limits of every level', () => {
      expect(loadConfig({ ...base, KYC_LIMITS: limits }).kycPolicy).toEqual({
        none: { perTransferMinor: 0n, dailySendMinor: 0n },
        basic: { perTransferMinor: 500n, dailySendMinor: 800n },
        full: {},
      });
    });
    it.each(['nope', '{"none":{},"basic":{}}', '{"none":{},"basic":{"dailySend":"1"},"full":{}}'])(
      'refuses %j, and says it is KYC_LIMITS',
      (value) => {
        expect(() => loadConfig({ ...base, KYC_LIMITS: value })).toThrow(/KYC_LIMITS/);
      },
    );
  });

  describe('asymmetric keys', () => {
    const env = { MONGODB_URI: 'mongodb://h', PSP_WEBHOOK_SECRET: secret };
    const pair = generateKeyPair();

    it('accepts public keys instead of a shared secret: the service then only verifies', () => {
      const { auth } = loadConfig({ ...env, AUTH_JWT_PUBLIC_KEYS: `k1:${pair.publicKey}` });

      expect(auth.publicKeys.map((k) => k.kid)).toEqual(['k1']);
      expect(auth).not.toHaveProperty('secret');
    });
    it('accepts both, for a time when old HS256 tokens are still around', () => {
      const { auth } = loadConfig({
        ...env,
        AUTH_JWT_SECRET: jwtSecret,
        AUTH_JWT_PUBLIC_KEYS: `k1:${pair.publicKey}`,
      });

      expect(auth.secret).toBe(jwtSecret);
      expect(auth.publicKeys).toHaveLength(1);
    });
    it('treats an empty value as unset, so one way of checking tokens is still required', () => {
      expect(() => loadConfig({ ...env, AUTH_JWT_PUBLIC_KEYS: '' })).toThrow(/AUTH_JWT_SECRET/);
    });
    it.each(['k1', 'k1:AAAA', `bad kid:${pair.publicKey}`])(
      'refuses the public keys %j',
      (value) => {
        expect(() => loadConfig({ ...env, AUTH_JWT_PUBLIC_KEYS: value })).toThrow(
          /AUTH_JWT_PUBLIC_KEYS/,
        );
      },
    );
    it('does not accept previous HS256 secrets without a current one', () => {
      expect(() =>
        loadConfig({
          ...env,
          AUTH_JWT_PUBLIC_KEYS: `k1:${pair.publicKey}`,
          AUTH_JWT_PREVIOUS_SECRETS: jwtSecret,
        }),
      ).toThrow(/AUTH_JWT_PREVIOUS_SECRETS/);
    });
  });
  describe('published keys (JWKS)', () => {
    const env = { MONGODB_URI: 'mongodb://h', PSP_WEBHOOK_SECRET: secret };
    const url = 'https://issuer.example/.well-known/jwks.json';

    it('is enough on its own to check tokens, and reads every hour by default', () => {
      const { auth } = loadConfig({ ...env, AUTH_JWKS_URL: url });

      expect(auth.jwks).toEqual({ url: new URL(url), refreshSeconds: 3600 });
      expect(auth).not.toHaveProperty('secret');
    });
    it('is off when not set, also when empty', () => {
      expect(loadConfig({ ...env, AUTH_JWT_SECRET: jwtSecret }).auth).not.toHaveProperty('jwks');
      expect(
        loadConfig({ ...env, AUTH_JWT_SECRET: jwtSecret, AUTH_JWKS_URL: '' }).auth,
      ).not.toHaveProperty('jwks');
    });
    it('reads the refresh period', () => {
      const { auth } = loadConfig({ ...env, AUTH_JWKS_URL: url, AUTH_JWKS_REFRESH_SECONDS: '600' });

      expect(auth.jwks?.refreshSeconds).toBe(600);
    });
    it.each(['59', '86401', 'x', '1.5'])('refuses a refresh period of %s', (value) => {
      expect(() =>
        loadConfig({ ...env, AUTH_JWKS_URL: url, AUTH_JWKS_REFRESH_SECONDS: value }),
      ).toThrow(/AUTH_JWKS_REFRESH_SECONDS/);
    });
    it('refuses a refresh period without a URL', () => {
      expect(() =>
        loadConfig({ ...env, AUTH_JWT_SECRET: jwtSecret, AUTH_JWKS_REFRESH_SECONDS: '600' }),
      ).toThrow(/AUTH_JWKS_REFRESH_SECONDS: needs AUTH_JWKS_URL/);
    });
    it.each([
      'http://issuer.example/jwks',
      'ftp://issuer.example/jwks',
      'https://u:p@issuer.example/',
      'nope',
    ])('refuses the URL %j', (value) => {
      expect(() =>
        loadConfig({ ...env, AUTH_JWT_SECRET: jwtSecret, AUTH_JWKS_URL: value }),
      ).toThrow(/AUTH_JWKS_URL/);
    });
  });
  describe('risk assessment', () => {
    const env = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };

    it('is off unless asked for, and its parameters are then not part of the configuration', () => {
      expect(loadConfig(env)).not.toHaveProperty('risk');
      expect(loadConfig({ ...env, RISK_MODE: 'off' })).not.toHaveProperty('risk');
      expect(loadConfig({ ...env, RISK_MODE: '' })).not.toHaveProperty('risk');
    });
    it('runs in the shadow with default thresholds and every rule set, newest first', () => {
      const { risk } = loadConfig({ ...env, RISK_MODE: 'shadow' });

      expect(risk?.params).toEqual(DEFAULT_RISK_PARAMS);
      expect(risk?.versions).toEqual(['2026-12-v2', '2026-12-v3', '2026-12-v1']);
    });
    it('reads which rule sets to run, in the order given', () => {
      const run = (v: string): readonly string[] | undefined =>
        loadConfig({ ...env, RISK_MODE: 'shadow', RISK_VERSIONS: v }).risk?.versions;

      expect(run('2026-12-v1')).toEqual(['2026-12-v1']);
      expect(run('2026-12-v1, 2026-12-v2')).toEqual(['2026-12-v1', '2026-12-v2']);
    });
    it.each(['2026-12-v9', '2026-12-v1,nope', '2026-12-v1,2026-12-v1', ','])(
      'refuses the rule sets %j',
      (value) => {
        expect(() => loadConfig({ ...env, RISK_VERSIONS: value })).toThrow(/RISK_VERSIONS/);
      },
    );
    it('queues high-risk payments for review unless told otherwise', () => {
      const from = (v?: string): 'medium' | 'high' | undefined =>
        loadConfig({
          ...env,
          RISK_MODE: 'shadow',
          ...(v === undefined ? {} : { RISK_REVIEW_FROM: v }),
        }).risk?.reviewFrom;

      expect(from()).toBe('high');
      expect(from('medium')).toBe('medium');
      expect(from('off')).toBeUndefined();
      expect(() => from('low')).toThrow(/RISK_REVIEW_FROM/);
    });
    it('does not search the documents unless asked to', () => {
      expect(loadConfig(env).docs).toBeUndefined();
    });
    it('reads where the document search gets its embeddings', () => {
      const { docs } = loadConfig({
        ...env,
        DOCS_EMBEDDING_BASE_URL: 'http://localhost:11434/v1',
        DOCS_EMBEDDING_MODEL: 'nomic-embed-text',
      });

      expect(docs).toEqual({
        dir: 'docs',
        embedding: { baseUrl: 'http://localhost:11434/v1', model: 'nomic-embed-text' },
        minScore: 0.3,
      });
    });
    it('reads the folder, the minimum score and the key of the document search', () => {
      const { docs } = loadConfig({
        ...env,
        DOCS_EMBEDDING_BASE_URL: 'https://api.example.com/v1',
        DOCS_EMBEDDING_MODEL: 'm',
        DOCS_EMBEDDING_API_KEY: 'k',
        DOCS_DIR: 'handbook',
        DOCS_MIN_SCORE: '0.5',
      });

      expect(docs).toEqual({
        dir: 'handbook',
        embedding: { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' },
        minScore: 0.5,
      });
    });
    it.each([
      [{ DOCS_EMBEDDING_BASE_URL: 'http://localhost:1/v1' }, /set both or neither/],
      [{ DOCS_EMBEDDING_MODEL: 'm' }, /set both or neither/],
      [{ DOCS_EMBEDDING_API_KEY: 'k' }, /DOCS_EMBEDDING_API_KEY: needs/],
      [
        { DOCS_EMBEDDING_BASE_URL: 'ftp://x', DOCS_EMBEDDING_MODEL: 'm' },
        /DOCS_EMBEDDING_BASE_URL: must start with http/,
      ],
      [
        { DOCS_EMBEDDING_BASE_URL: 'nope', DOCS_EMBEDDING_MODEL: 'm' },
        /DOCS_EMBEDDING_BASE_URL: must be a URL/,
      ],
      [
        {
          DOCS_EMBEDDING_BASE_URL: 'http://example.com/v1',
          DOCS_EMBEDDING_MODEL: 'm',
          DOCS_EMBEDDING_API_KEY: 'k',
        },
        /DOCS_EMBEDDING_BASE_URL: an API key requires https/,
      ],
      [
        {
          DOCS_EMBEDDING_BASE_URL: 'http://localhost/v1',
          DOCS_EMBEDDING_MODEL: 'm',
          DOCS_MIN_SCORE: '2',
        },
        /DOCS_MIN_SCORE/,
      ],
    ])('refuses the document search settings %j', (extra, message) => {
      expect(() => loadConfig({ ...env, ...extra })).toThrow(message);
    });
    it('reads thresholds', () => {
      const { risk } = loadConfig({ ...env, RISK_MODE: 'shadow', RISK_PARAMS: '{"fanIn":9}' });

      expect(risk?.params).toEqual({ ...DEFAULT_RISK_PARAMS, fanIn: 9 });
    });
    it('refuses unknown modes and bad thresholds, whether or not the mode is on', () => {
      expect(() => loadConfig({ ...env, RISK_MODE: 'block' })).toThrow(/RISK_MODE/);
      expect(() => loadConfig({ ...env, RISK_PARAMS: '{"typo":1}' })).toThrow(/RISK_PARAMS/);
      expect(() => loadConfig({ ...env, RISK_MODE: 'shadow', RISK_PARAMS: 'nope' })).toThrow(
        /RISK_PARAMS: not valid JSON/,
      );
    });
  });
  describe('KYC provider webhook', () => {
    const env = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };

    it('is off without a secret', () => {
      expect(loadConfig(env)).not.toHaveProperty('kycWebhookSecret');
      expect(loadConfig({ ...env, KYC_WEBHOOK_SECRET: '' })).not.toHaveProperty('kycWebhookSecret');
    });
    it('reads the secret, and wants at least 16 characters', () => {
      expect(loadConfig({ ...env, KYC_WEBHOOK_SECRET: 'k'.repeat(16) }).kycWebhookSecret).toBe(
        'k'.repeat(16),
      );
      expect(() => loadConfig({ ...env, KYC_WEBHOOK_SECRET: 'k'.repeat(15) })).toThrow(
        /KYC_WEBHOOK_SECRET/,
      );
    });
  });
  it('requires a token secret of at least 32 characters', () => {
    const env = { MONGODB_URI: 'mongodb://h', PSP_WEBHOOK_SECRET: secret };

    expect(() => loadConfig(env)).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadConfig({ ...env, AUTH_JWT_SECRET: 'x'.repeat(31) })).toThrow(
      /AUTH_JWT_SECRET/,
    );
    expect(() => loadConfig({ ...env, AUTH_JWT_SECRET: 'x'.repeat(32) })).not.toThrow();
  });
  it('treats an empty issuer or audience as unset', () => {
    const config = loadConfig({
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
      AUTH_JWT_ISSUER: '',
      AUTH_JWT_AUDIENCE: '',
    });

    expect(config.auth).toMatchObject({ issuer: 'payment-ai', audience: 'payment-ai' });
  });

  describe('assistant', () => {
    const base = {
      MONGODB_URI: 'mongodb://h',
      PSP_WEBHOOK_SECRET: secret,
      AUTH_JWT_SECRET: jwtSecret,
    };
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
    it('passes the reasoning effort of an OpenAI-compatible model', () => {
      expect(
        assistant({
          ASSISTANT_PROVIDER: 'openai-compatible',
          ASSISTANT_BASE_URL: 'http://localhost:11434/v1',
          ASSISTANT_MODEL: 'm',
          ASSISTANT_REASONING_EFFORT: 'none',
        }).model,
      ).toMatchObject({ reasoningEffort: 'none' });
    });
    it.each(['anthropic', 'http'])('refuses a reasoning effort for provider %s', (provider) => {
      expect(() =>
        assistant({
          ASSISTANT_PROVIDER: provider,
          ASSISTANT_BASE_URL: 'http://localhost:1/x',
          ASSISTANT_MODEL: 'm',
          ASSISTANT_API_KEY: 'k',
          ASSISTANT_REASONING_EFFORT: 'none',
        }),
      ).toThrow(/ASSISTANT_REASONING_EFFORT/);
    });
    it('refuses a reasoning effort that is not a plain word', () => {
      expect(() =>
        assistant({
          ASSISTANT_PROVIDER: 'openai-compatible',
          ASSISTANT_BASE_URL: 'http://localhost:1/v1',
          ASSISTANT_MODEL: 'm',
          ASSISTANT_REASONING_EFFORT: 'none; drop table',
        }),
      ).toThrow(/ASSISTANT_REASONING_EFFORT/);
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
    it('reads every agent limit and the draft lifetime', () => {
      expect(
        assistant({
          ASSISTANT_MAX_STEPS: '4',
          ASSISTANT_MAX_TOOL_CALLS: '5',
          ASSISTANT_MAX_DUPLICATE_CALLS: '2',
          ASSISTANT_MAX_INPUT_TOKENS: '3000',
          ASSISTANT_MAX_OUTPUT_TOKENS: '400',
          ASSISTANT_MAX_TOTAL_TOKENS: '4500',
          ASSISTANT_TOOL_TIMEOUT_MS: '2000',
          ASSISTANT_MODEL_TIMEOUT_MS: '60000',
          ASSISTANT_MAX_TOOL_RESULT_CHARS: '3000',
          ASSISTANT_DRAFT_TTL_SECONDS: '120',
        }).options,
      ).toEqual({
        draftTtlMs: 120_000,
        limits: {
          maxSteps: 4,
          maxToolCalls: 5,
          maxDuplicateCalls: 2,
          maxInputTokens: 3000,
          maxOutputTokens: 400,
          maxTotalTokens: 4500,
          toolTimeoutMs: 2000,
          modelTimeoutMs: 60_000,
          maxToolResultChars: 3000,
        },
      });
    });
    it('sets only the limits that are given', () => {
      expect(assistant({ ASSISTANT_MAX_STEPS: '3' }).options).toEqual({ limits: { maxSteps: 3 } });
    });
    it.each([
      ['a zero step limit', { ASSISTANT_MAX_STEPS: '0' }, /ASSISTANT_MAX_STEPS/],
      ['a fractional limit', { ASSISTANT_MAX_TOOL_CALLS: '2.5' }, /ASSISTANT_MAX_TOOL_CALLS/],
      [
        'text instead of a number',
        { ASSISTANT_MODEL_TIMEOUT_MS: 'fast' },
        /ASSISTANT_MODEL_TIMEOUT_MS/,
      ],
      [
        'a zero draft lifetime',
        { ASSISTANT_DRAFT_TTL_SECONDS: '0' },
        /ASSISTANT_DRAFT_TTL_SECONDS/,
      ],
      [
        'one reply bigger than the whole budget',
        { ASSISTANT_MAX_OUTPUT_TOKENS: '6000' },
        /ASSISTANT_MAX_OUTPUT_TOKENS.*ASSISTANT_MAX_TOTAL_TOKENS/,
      ],
      [
        'a request larger than the whole budget',
        { ASSISTANT_MAX_INPUT_TOKENS: '4000', ASSISTANT_MAX_TOTAL_TOKENS: '3000' },
        /ASSISTANT_MAX_INPUT_TOKENS.*ASSISTANT_MAX_TOTAL_TOKENS/,
      ],
      [
        'a daily budget smaller than one request',
        { ASSISTANT_TOKENS_PER_DAY: '4000' },
        /ASSISTANT_TOKENS_PER_DAY.*ASSISTANT_MAX_TOTAL_TOKENS/,
      ],
    ])('rejects %s', (_name, env, message) => {
      expect(() => assistant(env)).toThrow(message);
    });
    it('accepts a daily budget exactly one request big', () => {
      expect(assistant({ ASSISTANT_TOKENS_PER_DAY: '5000' }).options).toEqual({
        tokensPerDay: 5000,
      });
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
