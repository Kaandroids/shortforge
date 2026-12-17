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
  globalTeardown: './e2e/global-teardown.ts',
  projects: [
    // The first-run setup runs first and without retries: the token can be used only once.
    {
      name: 'setup',
      testMatch: 'setup.spec.ts',
      retries: 0,
      // A trace would record the token and the password typed into the form.
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    // One sign-in as the first user, kept for the specs that need a signed-in page.
    {
      name: 'auth',
      testMatch: 'auth.setup.ts',
      retries: 0,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    {
      name: 'chromium',
      testIgnore: [
        'setup.spec.ts',
        'auth.setup.ts',
        'about.spec.ts',
        'links-counters.spec.ts',
        'latency.spec.ts',
      ],
      dependencies: ['auth'],
      // Several specs type or hold credentials; a trace would record them.
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    // The overall totals of the link list change with every link any spec creates or deletes: this
    // spec runs alone, after all the others that touch links.
    {
      name: 'links-serial',
      testMatch: 'links-counters.spec.ts',
      fullyParallel: false,
      dependencies: ['auth', 'chromium'],
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    // Sends redirects at a steady rate and reads the server's own timings: it must share the
    // server with no other spec, so it starts only after the counters spec has finished.
    {
      name: 'latency',
      testMatch: 'latency.spec.ts',
      fullyParallel: false,
      dependencies: ['links-serial'],
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
    // Changes the site name, which the other specs read: it runs after all of them.
    {
      name: 'about',
      testMatch: 'about.spec.ts',
      dependencies: ['chromium', 'latency'],
      use: { ...devices['Desktop Chrome'], trace: 'off' },
    },
  ],
});
