import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createAttemptLimit } from '../api/index.js';
import { findByKeyword, resolvePrefixShorten, type AppFiles } from '../links/index.js';
import {
  addressKey,
  type Config,
  type Db,
  type ErrorPages,
  type Logger,
} from '../operations/index.js';
import type { Stats } from '../stats/index.js';
import { createClickWriter, type ClickJob } from './click-writer.js';
import { registerFixedRoutes } from './fixed.js';
import { createPublicHandler, type FindByKeyword } from './handler.js';
import { pages } from './pages.js';

export interface RedirectDeps {
  db: Db;
  config: Config;
  clicks: Pick<Stats, 'deriveClickFields' | 'recordClick'>;
  log: Pick<Logger, 'warn' | 'error'>;
  /** Test seams. Defaults: `findByKeyword` of links, 3000 ms, 4, 64, 4, 1000, 10 per minute. */
  findByKeyword?: FindByKeyword;
  lookupTimeoutMs?: number;
  maxConcurrentLookups?: number;
  maxQueuedLookups?: number;
  maxConcurrentWrites?: number;
  maxQueuedClicks?: number;
  clicksPerAddressPerMinute?: number;
  now?: () => number;
}

export interface Redirect {
  /** For operations' not-found handler: every `GET` and `HEAD` outside `/admin` and `/api/`. */
  handlePublicPath: (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
  /** `/`, `/robots.txt`, `/favicon.ico`, the root `onResponse` hook that queues clicks, and the `onClose` drain. */
  registerRoutes(app: FastifyInstance, options?: { appFiles?: AppFiles }): void;
  /** The 404 and 503 pages; operations renders every HTML 404 and 503 with them. */
  pages: ErrorPages;
  /** Test seam: resolves when no click is waiting or being written. */
  clicksIdle(): Promise<void>;
}

const DRAIN_MS = 2000;
const MINUTE_MS = 60_000;
/** Clicks counted per address and link in a minute; further visits are redirected, not counted. */
export const CLICKS_PER_ADDRESS_PER_MINUTE = 10;
/** Keyword lookups running at once; beyond that a lookup waits for a place. */
export const MAX_CONCURRENT_LOOKUPS = 4;
/** Lookups waiting for a place, in arrival order; beyond that a visitor gets the 503 page at once. */
export const MAX_QUEUED_LOOKUPS = 64;

/** Builds the redirect part of the application: the handler of public paths and the click writer. */
export function createRedirect(deps: RedirectDeps): Redirect {
  const now = deps.now ?? (() => Date.now());
  const writer = createClickWriter({
    record: (job: ClickJob) =>
      deps.clicks.recordClick(job.linkId, job.fields, { occurredAt: job.occurredAt }),
    log: deps.log,
    maxConcurrent: deps.maxConcurrentWrites ?? 4,
    maxQueued: deps.maxQueuedClicks ?? 1000,
  });
  // The same in-memory fixed-window store as the sign-in limits: one count per address and link.
  const cap = createAttemptLimit({
    max: deps.clicksPerAddressPerMinute ?? CLICKS_PER_ADDRESS_PER_MINUTE,
    timeWindowMs: MINUTE_MS,
    size: 10_000,
    now,
  });
  // Known once the routes are registered; the handler reads it per request.
  let appFiles: AppFiles | undefined;
  const handler = createPublicHandler({
    db: deps.db,
    config: deps.config,
    resolvePrefixShorten,
    appFiles: () => appFiles,
    log: deps.log,
    findByKeyword: deps.findByKeyword ?? findByKeyword,
    lookupTimeoutMs: deps.lookupTimeoutMs ?? 3000,
    maxConcurrentLookups: deps.maxConcurrentLookups ?? MAX_CONCURRENT_LOOKUPS,
    maxQueuedLookups: deps.maxQueuedLookups ?? MAX_QUEUED_LOOKUPS,
    now,
  });

  /** After the response: room first, then the cap, then the fields, so a drop costs nothing. */
  function queueClick(request: FastifyRequest): void {
    const click = handler.pending.get(request);
    if (click === undefined) return;
    handler.pending.delete(request);
    if (!writer.hasRoom()) {
      writer.drop('full');
      return;
    }
    try {
      cap.count(`${addressKey(request.ip)}:${click.linkId}`);
    } catch {
      writer.drop('limit');
      return;
    }
    const fields = deps.clicks.deriveClickFields(
      request.ip,
      request.headers['user-agent'],
      request.headers['referer'],
    );
    writer.enqueue({ ...click, fields });
  }

  return {
    handlePublicPath: handler.handle,
    pages,
    registerRoutes(app, options = {}) {
      appFiles = options.appFiles;
      registerFixedRoutes(app, { config: deps.config, appFiles: options.appFiles });
      app.addHook('onResponse', (request, reply, done) => {
        if (reply.statusCode === 302) queueClick(request);
        done();
      });
      app.addHook('onClose', () => writer.drain(DRAIN_MS));
    },
    async clicksIdle() {
      await new Promise((resolve) => setImmediate(resolve));
      await writer.idle();
    },
  };
}
