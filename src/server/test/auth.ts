import type { Authenticate, AuthContext } from '../api/index.js';

const keys: Record<string, AuthContext> = {
  'test-key': { user: { id: 'u1', username: 'test' }, via: 'key', keyId: 'k1' },
  'test-key-2': { user: { id: 'u2', username: 'test2' }, via: 'key', keyId: 'k2' },
};
const session: AuthContext = {
  user: { id: 'u1', username: 'test' },
  via: 'session',
  sessionId: 's1',
};

/**
 * A stand-in for the accounts module's authenticator, for tests only: two bearer keys and one
 * session cookie. Anything else is no caller.
 */
export const stubAuthenticate: Authenticate = (request) => {
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length);
    return Promise.resolve(Object.hasOwn(keys, token) ? (keys[token] ?? null) : null);
  }
  const cookies = (request.headers.cookie ?? '').split(';').map((part) => part.trim());
  return Promise.resolve(cookies.includes('sf_session=test-session') ? session : null);
};
