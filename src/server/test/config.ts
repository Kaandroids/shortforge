import { parseConfig, type Config } from '../operations/index.js';

/** A valid `Config` built through `parseConfig`; `overrides` are environment variables. */
export function testConfig(overrides: Record<string, string> = {}): Config {
  const result = parseConfig({
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgres://localhost/shortforge_test',
    ...overrides,
  });
  if (!result.ok) throw new Error(result.message);
  return result.config;
}
