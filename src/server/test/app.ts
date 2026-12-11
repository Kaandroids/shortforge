import type { FastifyInstance } from 'fastify';
import { buildApp, type AppOptions } from '../app.js';
import { testConfig } from './config.js';
import { captureLogger } from './capture-logger.js';

export interface TestApp {
  app: FastifyInstance;
  lines: Record<string, unknown>[];
}

/** `buildApp` with a valid configuration, a healthy database and a captured logger by default. */
export async function buildTestApp(overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const { logger, lines } = captureLogger();
  const app = await buildApp({
    config: testConfig(),
    logger,
    database: { check: () => Promise.resolve() },
    version: '1.2.3',
    ...overrides,
  });
  return { app, lines };
}
