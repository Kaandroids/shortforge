import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Load .env for local runs (DATABASE_URL for the integration test); CI sets the variables itself.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
    },
  },
});
