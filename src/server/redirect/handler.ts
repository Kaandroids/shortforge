import type { FastifyReply, FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import type { AppFiles } from '../links/index.js';
import type { Config, Db, Logger } from '../operations/index.js';
import { classify } from './classify.js';
import { notFound } from './pages.js';
import { createWindowedCount } from './windowed-count.js';

export type FindByKeyword = (
  db: Db,
  keyword: string,
) => Promise<{ id: number; url: string } | undefined>;

/** A click waiting for the response to be sent; the writer takes it from there. */
export interface PendingClick {
  linkId: number;
  keyword: string;
  occurredAt: Date;
}

/** The prefix-shortening rule of links: a path and query for the quick-shorten form, or nothing. */
export type ResolvePrefixShorten = (rawUrl: string) => string | undefined;

export interface HandlerDeps {
  db: Db;
  config: Pick<Config, 'publicUrl' | 'publicStats'>;
  resolvePrefixShorten: ResolvePrefixShorten;
  /** The files of the built admin app, whose `index.html` is the shell of the `+` page. Unset: none. */
  appFiles: () => AppFiles | undefined;
  log: Pick<Logger, 'warn'>;
  findByKeyword: FindByKeyword;
  lookupTimeoutMs: number;
  /** At most this many keyword lookups hold or wait for a pool connection at once. */
  maxConcurrentLookups: number;
  /** At most this many lookups wait, in arrival order, for one of those places. */
  maxQueuedLookups: number;
  now: () => number;
  /** Test seam: the window of the `redirect.lookupSlow` and `redirect.lookupRefused` lines. Default: one minute. */
  slowWindowMs?: number;
}

class LookupTimeout extends Error {}
class ClientGone extends Error {}

export interface PublicHandler {
  handle: (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
  /** The clicks of requests whose response has not been sent yet. */
  pending: WeakMap<FastifyRequest, PendingClick>;
}

/**
 * Answers a `GET` or `HEAD` of a public path. A keyword of an existing link gets the redirect and,
 * for `GET`, a pending click that the `onResponse` hook queues once the response is sent.
 */
export function createPublicHandler(deps: HandlerDeps): PublicHandler {
  const pending = new WeakMap<FastifyRequest, PendingClick>();
  const slow = createWindowedCount(
    (count) => deps.log.warn({ count }, t('redirect.lookupSlow')),
    deps.slowWindowMs,
  );
  // Of those, the ones refused because the waiting list was full.
  const refused = createWindowedCount(
    (count) => deps.log.warn({ count }, t('redirect.lookupRefused')),
    deps.slowWindowMs,
  );

  let inFlight = 0;
  const waiting: { start: () => void }[] = [];

  /** A lookup's place ends with its query; the place passes to the first waiter, if any. */
  function release(): void {
    const next = waiting.shift();
    // Handed on, the place is never freed, so no newcomer can take it before the waiter runs.
    if (next === undefined) inFlight -= 1;
    else next.start();
  }

  /**
   * A place among the lookups running at once: at once when one is free, else after the earlier
   * waiters (a freed place goes to a waiter first, so no place is free while anyone waits).
   * Refused at once when the waiting list is full; a waiter leaves the list when the time limit
   * passes or the visitor disconnects.
   */
  async function takePlace(limit: Promise<never>, gone: AbortSignal): Promise<void> {
    if (inFlight < deps.maxConcurrentLookups) {
      inFlight += 1;
      return;
    }
    if (gone.aborted) throw new ClientGone();
    if (waiting.length >= deps.maxQueuedLookups) {
      slow.add();
      refused.add();
      throw problem.unavailable();
    }
    /** Takes the waiter off the list; false when a place was handed to it already. */
    let leave = (): boolean => false;
    const turn = new Promise<void>((resolve) => {
      const waiter = { start: resolve };
      waiting.push(waiter);
      leave = () => {
        const index = waiting.indexOf(waiter);
        if (index < 0) return false;
        waiting.splice(index, 1);
        return true;
      };
    });
    let onGone = (): void => undefined;
    const disconnected = new Promise<never>((_resolve, reject) => {
      onGone = () => reject(new ClientGone());
      gone.addEventListener('abort', onGone, { once: true });
    });
    try {
      // A waiter given its place has it already, even if the limit or a disconnect comes next.
      await Promise.race([turn, limit, disconnected]);
    } catch (err) {
      // A place handed over after the limit or the disconnect settled the race, but before this
      // ran, would be used by nobody: it passes on.
      if (!leave()) release();
      throw err;
    } finally {
      gone.removeEventListener('abort', onGone);
    }
  }

  /**
   * The lookup within the time limit, which covers the wait for a place as well; the query
   * itself ends by the pool's own timeout.
   */
  async function lookup(
    keyword: string,
    gone: AbortSignal,
  ): Promise<{ id: number; url: string } | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new LookupTimeout()), deps.lookupTimeoutMs);
    });
    try {
      await takePlace(limit, gone);
      if (gone.aborted) {
        // The visitor left while the place was handed over: nobody waits for an answer.
        release();
        throw new ClientGone();
      }
      // A lookup counts until its query ends, so one that outlived its limit still counts.
      const query = deps.findByKeyword(deps.db, keyword);
      // A query that outlives the limit may fail later; nobody waits for it then.
      query.catch(() => undefined).finally(release);
      return await Promise.race([query, limit]);
    } catch (err) {
      if (err instanceof LookupTimeout) {
        slow.add();
        throw problem.unavailable();
      }
      // Nobody reads this answer; the 503 keeps the error log free of it.
      if (err instanceof ClientGone) throw problem.unavailable();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Aborts when the visitor's connection closes before the answer. The request's own signal
   * holds one listener per request, not one per request on the shared (pipelined) connection.
   */
  function lookupFor(
    request: FastifyRequest,
    keyword: string,
  ): Promise<{ id: number; url: string } | undefined> {
    // A connection closed before the signal was first read does not abort it any more.
    return lookup(keyword, request.socket.destroyed ? AbortSignal.abort() : request.signal);
  }

  /** The one 404 page, the same bytes and headers whatever the reason. */
  function answerNotFound(reply: FastifyReply): FastifyReply {
    return reply
      .code(404)
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(notFound());
  }

  return {
    pending,
    async handle(request, reply) {
      const classified = classify(request.url);
      if (classified.kind === 'prefix') {
        // The raw path is the visitor's data: it goes to the function and into the `Location`,
        // and nowhere else (not into a log line either).
        const target = deps.resolvePrefixShorten(request.url);
        if (target === undefined) return answerNotFound(reply);
        return reply
          .code(302)
          .header('Location', `${deps.config.publicUrl}${target}`)
          .header('Cache-Control', 'private, no-store')
          .header('X-Robots-Tag', 'noindex')
          .header('Content-Length', '0')
          .send();
      }
      if (classified.kind === 'stats') {
        // With the page switched off, or no app to serve, no lookup is made: the answer is the
        // one for an unknown keyword.
        const files = deps.appFiles();
        if (!deps.config.publicStats || files === undefined) return answerNotFound(reply);
        if ((await lookupFor(request, classified.keyword)) === undefined)
          return answerNotFound(reply);
        reply.type('text/html; charset=utf-8').header('X-Robots-Tag', 'noindex');
        await files.send(reply, 'index.html', 'no-store');
        return reply;
      }
      const link =
        classified.kind === 'keyword' ? await lookupFor(request, classified.keyword) : undefined;
      if (classified.kind !== 'keyword' || link === undefined) return answerNotFound(reply);
      // The stored URL passed the link rules, so the parser accepts it; this is its ASCII form.
      const location = new URL(link.url).href;
      if (request.method === 'GET') {
        pending.set(request, {
          linkId: link.id,
          keyword: classified.keyword,
          occurredAt: new Date(deps.now()),
        });
      }
      return reply
        .code(302)
        .header('Location', location)
        .header('Cache-Control', 'private, no-store')
        .header('X-Robots-Tag', 'noindex')
        .header('Content-Length', '0')
        .send();
    },
  };
}
