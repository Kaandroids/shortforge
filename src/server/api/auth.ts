import type { FastifyReply, FastifyRequest } from 'fastify';

export interface AuthContext {
  user: { id: string; username: string };
  via: 'session' | 'key';
  sessionId?: string;
  keyId?: string;
}

/**
 * Returns the caller, or null when no credential is present or valid. May throw
 * `problem.unauthenticated(title)`. It receives the reply to send or clear the session cookie.
 *
 * A `Bearer` header decides alone: a bad key is a 401 and never falls back to the cookie. An
 * `Authorization` header with another scheme is ignored and the cookie is tried.
 */
export type Authenticate = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<AuthContext | null>;

/** The authenticator of a server whose accounts do not exist yet: nobody is signed in. */
export const denyAll: Authenticate = () => Promise.resolve(null);

export interface RouteLimit {
  max: number;
  timeWindowMs: number;
  key?: 'caller' | 'address' | 'network' | ((request: FastifyRequest) => string | undefined);
  /** Routes whose entries name the same bucket share one counter. */
  bucket?: string;
}

export interface ApiRouteConfig {
  /**
   * Default `required`: a session or a key. `session` allows a session only, and an API key gets
   * 403. `none` is for the public routes only.
   */
  auth?: 'required' | 'session' | 'none';
  /** On top of the limits of the whole scope. */
  limit?: RouteLimit | readonly RouteLimit[];
}

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: ApiRouteConfig['auth'];
    limit?: ApiRouteConfig['limit'];
  }
  interface FastifyRequest {
    /** The caller; null only on routes with `auth: 'none'`. */
    auth: AuthContext | null;
  }
}
