import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './chromium',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: '../tmp/test-results',
  reporter: [['list'], ['./coverage-reporter.ts']],
});
