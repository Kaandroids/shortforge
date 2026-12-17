import type { Config } from '../config.js';

const policy = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
  // No page of the application is meant to be framed, the public statistics page included.
  "frame-ancestors 'none'",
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

/** The headers of every response. */
export function securityHeaders(config: Pick<Config, 'publicUrl'>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Security-Policy': policy,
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
  for (const [name, value] of Object.entries(securityHeaders(config))) {
    reply.header(name, value);
  }
}
