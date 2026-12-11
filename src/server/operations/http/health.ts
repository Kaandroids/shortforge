import type { FastifyInstance } from 'fastify';
import { t } from '../../../shared/strings.js';
import type { Config } from '../config.js';
import type { Database } from '../database.js';
import type { Logger } from '../logger.js';
import { createTrustCheck, normaliseAddress } from './address.js';

const checkTimeoutMs = 2000;
const reuseMs = 2000;

/**
 * The shared database check: at most one `check` in flight, and a settled result is reused for
 * two seconds, so that many probes cost one query per window.
 */
export function createSharedCheck(
  database: Pick<Database, 'check'>,
  log: Pick<Logger, 'warn' | 'info'>,
  now: () => number = () => Date.now(),
): () => Promise<boolean> {
  let inFlight: Promise<boolean> | undefined;
  let settled: { at: number; ok: boolean } | undefined;
  let failing = false;

  const run = async (): Promise<boolean> => {
    try {
      await database.check(checkTimeoutMs);
      if (failing) {
        failing = false;
        log.info(t('health.checkRecovered'));
      }
      return true;
    } catch (err) {
      // Only a change of state is logged, not every probe.
      if (!failing) {
        failing = true;
        log.warn({ err }, t('health.checkFailed'));
      }
      return false;
    }
  };

  return () => {
    if (settled !== undefined && now() - settled.at < reuseMs) return Promise.resolve(settled.ok);
    inFlight ??= run().then((ok) => {
      settled = { at: now(), ok };
      inFlight = undefined;
      return ok;
    });
    return inFlight;
  };
}

export interface HealthOptions {
  config: Pick<Config, 'trustProxy'>;
  database: Pick<Database, 'check'>;
  version: string;
  now?: () => number;
}

/** `GET /healthz`: public, not rate limited, never cached. The client address is never logged. */
export function registerHealth(app: FastifyInstance, options: HealthOptions): void {
  const isTrusted = createTrustCheck(options.config.trustProxy);
  const check = createSharedCheck(options.database, app.log, options.now);

  app.get('/healthz', async (request, reply) => {
    const ok = await check();
    const peer = normaliseAddress(request.socket.remoteAddress);
    const body = {
      status: ok ? 'ok' : 'unavailable',
      version: options.version,
      database: ok ? 'ok' : 'unreachable',
      clientAddress: normaliseAddress(request.ip),
      viaTrustedProxy: isTrusted(peer) && request.headers['x-forwarded-for'] !== undefined,
    };
    return reply
      .code(ok ? 200 : 503)
      .header('Cache-Control', 'no-store')
      .send(body);
  });
}
