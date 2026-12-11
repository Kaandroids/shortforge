import type { FastifyRequest } from 'fastify';

export interface AuthContext {
  user: { id: string; username: string };
  via: 'session' | 'key';
  sessionId?: string;
  keyId?: string;
}

/** Returns the caller, or null when no credential is present or valid. May throw `problem.unauthenticated(title)`. */
export type Authenticate = (request: FastifyRequest) => Promise<AuthContext | null>;

/** The authenticator of a server whose accounts do not exist yet: nobody is signed in. */
export const denyAll: Authenticate = () => Promise.resolve(null);

export interface RouteLimit {
  max: number;
  timeWindowMs: number;
  key?: 'caller' | 'address' | ((request: FastifyRequest) => string | undefined);
}

export interface ApiRouteConfig {
  /** Default `required`. */
  auth?: 'required' | 'none';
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
