import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Each file gets its own process: tests set FAKE_AGY_* on process.env.
    pool: 'forks',
    testTimeout: 30_000,
  },
});
