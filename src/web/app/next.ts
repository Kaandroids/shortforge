// eslint-disable-next-line no-control-regex -- the point is to find control characters
const CONTROL = /[\u0000-\u001f\u007f]/;

function hasControl(value: string): boolean {
  if (CONTROL.test(value)) return true;
  try {
    return CONTROL.test(decodeURIComponent(value));
  } catch {
    // An address that cannot be decoded is not one the app made.
    return true;
  }
}

/**
 * The path to return to after sign-in: one that starts with a single `/`, with no backslash, no
 * control character (also after decoding), no scheme and no `//`, and that is not the login or
 * setup route. Anything else is the start page.
 */
export function safeNext(next: string | null | undefined): string {
  if (typeof next !== 'string' || !next.startsWith('/')) return '/';
  if (next.includes('\\') || next.includes('//') || hasControl(next)) return '/';
  const path = (next.split(/[?#]/, 1)[0] ?? '').toLowerCase();
  if (['/login', '/setup'].some((route) => path === route || path.startsWith(`${route}/`))) {
    return '/';
  }
  return next;
}

export type LoginNotice = 'loggedOut' | 'setupDone' | 'sessionEnded';

/**
 * The router state that carries a notice to the login route. The login screen keeps the notice
 * and removes it from the history entry once read, so that a reload does not repeat it.
 */
export interface LoginState {
  notice?: LoginNotice;
}
