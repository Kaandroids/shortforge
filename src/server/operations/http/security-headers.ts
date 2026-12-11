import type { Config } from '../config.js';

const policy = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** The path of the request without its query string, percent-decoded; undefined when it cannot be decoded. */
export function requestPath(url: string): string | undefined {
  const path = url.split('?', 1)[0] ?? '';
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

// A path that cannot be decoded gets the stricter policy too.
function underAdmin(url: string): boolean {
  const path = requestPath(url);
  return path === undefined || path === '/admin' || path.startsWith('/admin/');
}

/** The headers of every response. `url` is the request's raw URL. */
export function securityHeaders(
  config: Pick<Config, 'publicUrl'>,
  url: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Security-Policy': underAdmin(url) ? `${policy}; frame-ancestors 'none'` : policy,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (config.publicUrl.startsWith('https:')) {
    headers['Strict-Transport-Security'] = 'max-age=31536000';
  }
  return headers;
}

/** Sets `X-Request-Id` and the security headers; one function for the hooks and for `frameworkErrors`. */
export function applyResponseHeaders(
  config: Pick<Config, 'publicUrl'>,
  request: { id: string; url: string },
  reply: { header(name: string, value: string): unknown },
): void {
  reply.header('X-Request-Id', request.id);
  for (const [name, value] of Object.entries(securityHeaders(config, request.url))) {
    reply.header(name, value);
  }
}
