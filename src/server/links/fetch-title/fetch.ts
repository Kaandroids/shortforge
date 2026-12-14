import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { getLogger } from '../../operations/index.js';
import type { TitleFetcher } from '../create.js';
import { addressForms, isPublicAddress, stripBrackets } from './addresses.js';
import { extractTitle } from './html.js';
import { resolveHost, type ResolveHost } from './resolve.js';

export interface TitleFetcherOptions {
  /** Test seam: default `resolveHost` (resolve.ts). */
  resolve?: ResolveHost;
  /** Test seam: default the address policy of addresses.ts. */
  isPublicAddress?: (address: string) => boolean;
  /** The addresses of the site itself, which are never fetched. Default: none known. */
  ownAddresses?: () => Promise<readonly string[]>;
  /** Test seam: the ports that may be fetched, so that a local server can play a site. Default 80 and 443. */
  ports?: readonly number[];
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  maxInFlight?: number;
}

type Reason =
  | 'refused-address'
  | 'refused-port'
  | 'refused-url'
  | 'busy'
  | 'timeout'
  | 'too-many-redirects'
  | 'not-html'
  | 'encoded'
  | 'status'
  | 'error';

/** A planned end of a fetch: it answers no title and logs the reason. */
class Stop extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The fetches running in this process, whichever fetcher started them. */
let inFlight = 0;

function debug(reason: Reason, code?: string): void {
  try {
    getLogger().debug(
      code === undefined ? { reason } : { reason, code },
      'title fetch gave no title',
    );
  } catch {
    // No logger is set (a unit test): nothing to log to.
  }
}

/** Lets a promise that ignores the signal end when the signal aborts. */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      reject(new Stop('timeout'));
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', abort);
    });
  });
}

/** What a request to one pinned address gave. */
type Answer = { redirect: string } | { bytes: Buffer; contentType: string };

function pinned(address: string): LookupFunction {
  const family = isIP(address);
  return (_host, options, callback) => {
    if (typeof options === 'object' && options.all === true) {
      callback(null, [{ address, family }]);
    } else {
      callback(null, address, family);
    }
  };
}

function request(
  url: URL,
  address: string,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Answer> {
  const secure = url.protocol === 'https:';
  const host = stripBrackets(url.hostname);
  return new Promise<Answer>((resolve, reject) => {
    const req = (secure ? https : http).request(
      {
        protocol: url.protocol,
        hostname: host,
        port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; Shortforge)',
          Accept: 'text/html',
          'Accept-Encoding': 'identity',
        },
        agent: false,
        lookup: pinned(address),
        ...(secure && isIP(host) === 0 ? { servername: host } : {}),
        maxHeaderSize: 16 * 1024,
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (REDIRECTS.has(status)) {
          const location = res.headers.location;
          res.destroy();
          if (typeof location === 'string' && location !== '') resolve({ redirect: location });
          else reject(new Stop('status'));
          return;
        }
        if (status !== 200) {
          res.destroy();
          reject(new Stop('status'));
          return;
        }
        const encoding = res.headers['content-encoding'];
        if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') {
          res.destroy();
          reject(new Stop('encoded'));
          return;
        }
        const contentType = res.headers['content-type'] ?? '';
        if (contentType.split(';')[0]?.trim().toLowerCase() !== 'text/html') {
          res.destroy();
          reject(new Stop('not-html'));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          resolve({ bytes: Buffer.concat(chunks).subarray(0, maxBytes), contentType });
        };
        res.on('data', (chunk: Buffer) => {
          if (done) return;
          chunks.push(chunk);
          total += chunk.length;
          if (total >= maxBytes) {
            finish();
            res.destroy();
            req.destroy();
          }
        });
        res.on('end', finish);
        res.on('error', reject);
        res.on('close', () => {
          if (!done) reject(new Error('connection closed'));
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * The guarded title fetcher of ADR 0027. Each step is described in the M3 design: the host is
 * resolved once, every record must be public and not the site's own, the connection goes to the
 * checked address, every redirect starts over, and one deadline covers everything. It never
 * throws; any refusal or failure answers `null`.
 */
export function createTitleFetcher(options: TitleFetcherOptions = {}): TitleFetcher {
  const resolve = options.resolve ?? resolveHost;
  const isPublic = options.isPublicAddress ?? isPublicAddress;
  const own = options.ownAddresses ?? (() => Promise.resolve([]));
  const ports = options.ports ?? [80, 443];
  const timeoutMs = options.timeoutMs ?? 3000;
  const maxBytes = options.maxBytes ?? 262_144;
  const maxRedirects = options.maxRedirects ?? 3;
  const maxInFlight = options.maxInFlight ?? 8;

  /** Parses, checks and resolves one hop; the address to connect to. */
  async function checkedAddress(url: URL, signal: AbortSignal): Promise<string> {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Stop('refused-url');
    if (url.username !== '' || url.password !== '') throw new Stop('refused-url');
    const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
    if (!ports.includes(port)) throw new Stop('refused-port');
    const host = stripBrackets(url.hostname);
    const addresses = isIP(host) === 0 ? await resolve(host, signal) : [host];
    const [first] = addresses;
    if (first === undefined || !addresses.every((address) => isPublic(address))) {
      throw new Stop('refused-address');
    }
    const site = new Set((await own()).flatMap((address) => addressForms(address)));
    if (addresses.some((address) => addressForms(address).some((form) => site.has(form)))) {
      throw new Stop('refused-address');
    }
    return first;
  }

  async function run(start: string, signal: AbortSignal): Promise<string | null> {
    let url = new URL(start);
    for (let redirects = 0; ; redirects++) {
      const address = await checkedAddress(url, signal);
      const answer = await request(url, address, signal, maxBytes);
      if ('bytes' in answer) return extractTitle(answer.bytes, answer.contentType);
      if (redirects >= maxRedirects) throw new Stop('too-many-redirects');
      url = new URL(answer.redirect, url);
    }
  }

  return async (url) => {
    if (inFlight >= maxInFlight) {
      debug('busy');
      return null;
    }
    inFlight++;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await until(run(url, signal), signal);
    } catch (error) {
      if (error instanceof Stop) debug(error.reason);
      else if (signal.aborted) debug('timeout');
      else {
        const code = (error as { code?: unknown } | null)?.code;
        debug('error', typeof code === 'string' ? code : undefined);
      }
      return null;
    } finally {
      inFlight--;
    }
  };
}
