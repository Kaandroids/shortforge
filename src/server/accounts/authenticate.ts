import type { FastifyReply, FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import type { AuthContext, Authenticate } from '../api/index.js';
import type { Config, Db } from '../operations/index.js';
import { findApiKey, touchApiKey } from './api-keys.js';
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
import { isApiKeyShaped } from './tokens.js';

export interface AuthenticateDeps {
  db: Db;
  config: Config;
}

/** True when the `Authorization` header uses the Bearer scheme; any other scheme is ignored. */
function isBearer(header: string | undefined): header is string {
  return header !== undefined && /^bearer(\s|$)/i.test(header);
}

/**
 * The Bearer branch. The header decides alone: anything but `Bearer <key>` with a key of the
 * right form, an unknown key and a revoked key are all the same 401, and the cookie is never
 * tried after it.
 */
async function authenticateBearer(db: Db, header: string): Promise<AuthContext> {
  const match = /^bearer (\S+)$/i.exec(header);
  const key = match?.[1];
  if (key === undefined || !isApiKeyShaped(key)) throw problem.unauthenticated();
  const found = await findApiKey(db, key);
  if (found === undefined) throw problem.unauthenticated();
  await touchApiKey(db, found.id, Date.now());
  return { user: found.user, via: 'key', keyId: found.id };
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

  return (request, reply) => {
    const header = request.headers.authorization;
    return isBearer(header) ? authenticateBearer(db, header) : fromCookie(request, reply);
  };
}
