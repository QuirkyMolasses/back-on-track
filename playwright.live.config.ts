import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/live',
  testMatch: '*.live.spec.ts',
  globalSetup: './tests/e2e/build-artifacts.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: '.test-auth/results',
  use: { screenshot: 'off', trace: 'off', video: 'off' },
});
