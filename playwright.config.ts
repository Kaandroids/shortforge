import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: process.env['CI'] === 'true',
  retries: process.env['CI'] === 'true' ? 1 : 0,
  reporter: process.env['CI'] === 'true' ? [['github'], ['html']] : 'list',
  use: {
    // The stack is started separately with `docker compose -f compose.yaml -f compose.dev.yaml up -d --build --wait`.
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  globalSetup: './e2e/global-setup.ts',
  projects: [
    // The first-run setup runs first and without retries: the token can be used only once.
    {
      name: 'setup',
      testMatch: 'setup.spec.ts',
      retries: 0,
      // A trace would record the token and the password typed into the form.
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    {
      name: 'chromium',
      testIgnore: 'setup.spec.ts',
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
