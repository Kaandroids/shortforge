import type { FastifyReply, FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import type { AuthContext, Authenticate } from '../api/index.js';
import type { Config, Db } from '../operations/index.js';
import {
  clearSessionCookie,
  deleteSessionById,
  findSession,
  isExpired,
  presentedToken,
  setSessionCookie,
  slide,
  slideDue,
} from './sessions.js';

export interface AuthenticateDeps {
  db: Db;
  config: Config;
}

/** True when the `Authorization` header uses the Bearer scheme; any other scheme is ignored. */
function isBearer(header: string | undefined): boolean {
  return header !== undefined && /^bearer(\s|$)/i.test(header);
}

/**
 * The Bearer branch. API keys arrive with their own issue, so a Bearer header is refused here:
 * it decides alone, and the cookie is never tried after it.
 */
function authenticateBearer(): Promise<AuthContext | null> {
  return Promise.reject(problem.unauthenticated());
}

/**
 * One credential check per request: a Bearer header first, else the session cookie. Returns the
 * caller, null when there is no credential, or throws the 401 for a credential that fails.
 */
export function createAuthenticate({ db, config }: AuthenticateDeps): Authenticate {
  async function fromCookie(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<AuthContext | null> {
    // A value of the wrong form is no cookie at all: no query is made for it.
    const token = presentedToken(request, config);
    if (token === undefined) return null;
    const session = await findSession(db, token);
    if (session === undefined) {
      clearSessionCookie(reply, config);
      throw problem.unauthenticated();
    }
    const now = Date.now();
    if (isExpired(session, now)) {
      await deleteSessionById(db, session.id);
      clearSessionCookie(reply, config);
      throw problem.unauthenticated();
    }
    if (slideDue(session.lastSeenAt, now)) {
      const slid = await slide(db, session, now);
      if (slid !== undefined) setSessionCookie(reply, config, token, slid.expiresAt, now);
    }
    return { user: session.user, via: 'session', sessionId: session.id };
  }

  return (request, reply) =>
    isBearer(request.headers.authorization) ? authenticateBearer() : fromCookie(request, reply);
}
