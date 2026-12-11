import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Integration tests need a real MongoDB: run them with `npm run test:integration`.
    exclude: ['**/node_modules/**', 'src/**/*.integration.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/server.ts',
        'src/app.module.ts', // wiring only
        'src/**/testing/**', // test doubles
        'src/**/mongo/**', // covered by integration tests
      ],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
