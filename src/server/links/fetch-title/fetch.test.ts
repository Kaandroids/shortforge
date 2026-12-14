import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLogger } from '../../operations/index.js';
import { captureLogger } from '../../test/capture-logger.js';
import { isPublicAddress } from './addresses.js';
import { createTitleFetcher, type TitleFetcherOptions } from './fetch.js';

// Local servers play the sites. The policy is replaced by one that also accepts 127.0.0.1, and
// the resolver by a table, so no test touches the internet or the system's name servers.

interface Site {
  port: number;
  hits: http.IncomingMessage[];
  closed: number;
  close: () => Promise<void>;
}

const sites: Site[] = [];

async function serve(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  host = '127.0.0.1',
): Promise<Site> {
  const hits: http.IncomingMessage[] = [];
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    hits.push(req);
    handler(req, res);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      site.closed++;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const site: Site = {
    port: (server.address() as net.AddressInfo).port,
    hits,
    closed: 0,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
  sites.push(site);
  return site;
}

const page = (title: string, type = 'text/html; charset=utf-8') => {
  return (_req: http.IncomingMessage, res: http.ServerResponse): void => {
    res.writeHead(200, { 'Content-Type': type });
    res.end(`<!doctype html><title>${title}</title>`);
  };
};

const redirect = (location: string, status = 302) => {
  return (_req: http.IncomingMessage, res: http.ServerResponse): void => {
    res.writeHead(status, { Location: location });
    res.end();
  };
};

/** A policy that also accepts the loopback address a local server listens on. */
const testPolicy = (address: string): boolean =>
  address === '127.0.0.1' || address === '::1' || isPublicAddress(address);

/** Host names to the address they resolve to; the call count and the hosts asked are recorded. */
function table(records: Record<string, string[]>) {
  const asked: string[] = [];
  const resolve = vi.fn((host: string): Promise<string[]> => {
    asked.push(host);
    return Promise.resolve(records[host] ?? []);
  });
  return { resolve, asked };
}

function fetcher(site: Site, extra: Partial<TitleFetcherOptions> = {}) {
  const { resolve } = table({ 'site.test': ['127.0.0.1'], 'other.test': ['127.0.0.1'] });
  return create({
    resolve,
    isPublicAddress: testPolicy,
    ports: [site.port],
    ...extra,
  });
}

/** The fetcher with no own addresses unless a test gives some. */
function create(
  options: Omit<TitleFetcherOptions, 'ownAddresses'> & Partial<TitleFetcherOptions> = {},
) {
  return createTitleFetcher({ ownAddresses: () => Promise.resolve([]), ...options });
}

afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()));
});

describe('a fetch of a page', () => {
  it('reads the title and sends the headers of the design, no cookie, no referrer', async () => {
    const site = await serve(page('Hello &amp; welcome'));
    expect(await fetcher(site)(`http://site.test:${site.port}/a/b?q=1#frag`)).toBe(
      'Hello & welcome',
    );
    const [seen] = site.hits;
    expect(seen?.url).toBe('/a/b?q=1');
    expect(seen?.headers).toMatchObject({
      host: `site.test:${site.port}`,
      accept: 'text/html',
      'accept-encoding': 'identity',
      'user-agent': 'Mozilla/5.0 (compatible; Shortforge)',
    });
    expect(seen?.headers.cookie).toBeUndefined();
    expect(seen?.headers.referer).toBeUndefined();
    expect(seen?.headers.authorization).toBeUndefined();
  });

  it('accepts text/html in any case with parameters, and no title when the page has none', async () => {
    const upper = await serve(page('Upper', 'TEXT/HTML;charset=UTF-8'));
    expect(await fetcher(upper)(`http://site.test:${upper.port}/`)).toBe('Upper');
    const none = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<p>no title</p>');
    });
    expect(await fetcher(none)(`http://site.test:${none.port}/`)).toBeNull();
  });

  it('gives no title for a page that is not text/html', async () => {
    for (const type of ['application/json', 'image/png', 'text/plain', 'application/xhtml+xml']) {
      const site = await serve(page('Nope', type));
      expect(await fetcher(site)(`http://site.test:${site.port}/`), type).toBeNull();
      expect(site.hits).toHaveLength(1);
    }
  });

  it('gives no title for an encoded answer', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
      res.end('<title>Hidden</title>');
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBeNull();
    expect(site.hits[0]?.headers['accept-encoding']).toBe('identity');
  });

  it('accepts an explicit identity encoding', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'identity' });
      res.end('<title>Plain</title>');
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBe('Plain');
  });

  it('gives no title for a status other than 200', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<title>Not found</title>');
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBeNull();
  });

  it('decodes ISO-8859-1 and Shift_JIS pages to UTF-8', async () => {
    const latin = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=ISO-8859-1' });
      res.end(Buffer.from('<title>café crème</title>', 'latin1'));
    });
    expect(await fetcher(latin)(`http://site.test:${latin.port}/`)).toBe('café crème');
    const sjis = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<meta charset="Shift_JIS"><title>');
      res.write(Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]));
      res.end('</title>');
    });
    expect(await fetcher(sjis)(`http://site.test:${sjis.port}/`)).toBe('こんにちは');
  });

  it('reads a page whose title is split over several chunks', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<html><head><ti');
      setTimeout(() => res.write('tle>Spl'), 10);
      setTimeout(() => res.end('it</title>'), 20);
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBe('Split');
  });
});

describe('the size limit', () => {
  it('cuts a 300 KB page at 256 KB: a title before the cut is read, the connection is dropped', async () => {
    const before = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<title>Early</title>');
      res.write(Buffer.alloc(300 * 1024, 0x20));
      res.end('<title>Late</title>');
    });
    expect(await fetcher(before)(`http://site.test:${before.port}/`)).toBe('Early');

    const after = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write(Buffer.alloc(260 * 1024, 0x20));
      res.end('<title>Too late</title>');
    });
    expect(await fetcher(after)(`http://site.test:${after.port}/`)).toBeNull();
  });

  it('closes the socket once the limit is reached', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<title>Cut</title>');
      const timer = setInterval(() => res.write(Buffer.alloc(64 * 1024, 0x20)), 5);
      res.on('close', () => {
        clearInterval(timer);
      });
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBe('Cut');
    await vi.waitFor(() => {
      expect(site.closed).toBe(1);
    });
  });

  it('never reads past the declared Content-Length, whatever the server sends after it', async () => {
    const rawSockets = new Set<net.Socket>();
    const raw = net.createServer((socket) => {
      rawSockets.add(socket);
      socket.on('error', () => undefined);
      socket.once('data', () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 10\r\nConnection: close\r\n\r\n',
        );
        socket.write('<title>Over</title>');
        const timer = setInterval(() => socket.write(Buffer.alloc(64 * 1024, 0x20)), 5);
        socket.on('close', () => {
          clearInterval(timer);
        });
      });
    });
    await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
    const port = (raw.address() as net.AddressInfo).port;
    try {
      const { resolve } = table({ 'site.test': ['127.0.0.1'] });
      const fetch = create({
        resolve,
        isPublicAddress: testPolicy,
        ports: [port],
        maxBytes: 100,
      });
      // The page is cut after ten bytes, so its title has no closing tag.
      expect(await fetch(`http://site.test:${port}/`)).toBeNull();
    } finally {
      raw.close();
      for (const socket of rawSockets) socket.destroy();
    }
  });
});

describe('a close-delimited body', () => {
  it('is cut at 256 KB with the title before the cut found, and the socket is closed', async () => {
    const sockets = new Set<net.Socket>();
    const raw = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n');
        socket.write('<title>Unbounded</title>');
        const timer = setInterval(() => socket.write(Buffer.alloc(64 * 1024, 0x20)), 2);
        socket.on('close', () => {
          clearInterval(timer);
          closed = true;
        });
      });
    });
    let closed = false;
    await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
    const port = (raw.address() as net.AddressInfo).port;
    try {
      const { resolve } = table({ 'site.test': ['127.0.0.1'] });
      const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [port] });
      expect(await fetch(`http://site.test:${port}/`)).toBe('Unbounded');
      await vi.waitFor(() => {
        expect(closed).toBe(true);
      });
    } finally {
      raw.close();
      for (const socket of sockets) socket.destroy();
    }
  });
});

describe('the deadline', () => {
  it('stops a server that never answers after about 3 seconds', async () => {
    const site = await serve(() => undefined);
    const started = performance.now();
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBeNull();
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(2900);
    expect(elapsed).toBeLessThan(4500);
  }, 10_000);

  it('stops a server that stalls in the middle of the body', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<title>Never fin');
    });
    const started = performance.now();
    expect(await fetcher(site, { timeoutMs: 300 })(`http://site.test:${site.port}/`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('also covers the resolver: a resolver that never answers ends with the deadline', async () => {
    const site = await serve(page('x'));
    const started = performance.now();
    const title = await create({
      resolve: () => new Promise<string[]>(() => undefined),
      isPublicAddress: testPolicy,
      ports: [site.port],
      timeoutMs: 200,
    })(`http://site.test:${site.port}/`);
    expect(title).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
    expect(site.hits).toHaveLength(0);
  });

  it('covers all redirects together', async () => {
    const site = await serve((req, res) => {
      setTimeout(() => {
        res.writeHead(302, { Location: `/${req.url?.length ?? 0}x` });
        res.end();
      }, 120);
    });
    const started = performance.now();
    expect(await fetcher(site, { timeoutMs: 300 })(`http://site.test:${site.port}/a`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('redirects', () => {
  it('follows a redirect, absolute or relative, and re-resolves the new host', async () => {
    const target = await serve(page('Moved'));
    const first = await serve((req, res) => {
      if (req.url === '/start') redirect(`http://other.test:${target.port}/new`)(req, res);
      else page('Relative')(req, res);
    });
    const { resolve, asked } = table({ 'site.test': ['127.0.0.1'], 'other.test': ['127.0.0.1'] });
    const fetch = create({
      resolve,
      isPublicAddress: testPolicy,
      ports: [first.port, target.port],
    });
    expect(await fetch(`http://site.test:${first.port}/start`)).toBe('Moved');
    expect(asked).toEqual(['site.test', 'other.test']);
    expect(target.hits[0]?.headers.host).toBe(`other.test:${target.port}`);

    const relative = await serve((req, res) => {
      if (req.url === '/start') redirect('/final', 301)(req, res);
      else page('Relative')(req, res);
    });
    expect(await fetcher(relative)(`http://site.test:${relative.port}/start`)).toBe('Relative');
  });

  it('follows each of the five redirect statuses', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const site = await serve((req, res) => {
        if (req.url === '/') redirect('/ok', status)(req, res);
        else page(`Status ${status}`)(req, res);
      });
      expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBe(`Status ${status}`);
    }
  });

  it('does not request a redirect to a host with a non-public address', async () => {
    const target = await serve(page('Secret'));
    const first = await serve(redirect(`http://internal.test:${target.port}/`));
    const { resolve, asked } = table({ 'site.test': ['127.0.0.1'], 'internal.test': ['10.0.0.1'] });
    const fetch = create({
      resolve,
      isPublicAddress: testPolicy,
      ports: [first.port, target.port],
    });
    expect(await fetch(`http://site.test:${first.port}/`)).toBeNull();
    expect(asked).toEqual(['site.test', 'internal.test']);
    expect(target.hits).toHaveLength(0);
  });

  it('does not request a redirect to an IP literal that is not public', async () => {
    const first = await serve(redirect('http://169.254.169.254/latest/meta-data/'));
    const { resolve } = table({ 'site.test': ['127.0.0.1'] });
    const fetch = create({
      resolve,
      isPublicAddress: testPolicy,
      ports: [first.port, 80],
    });
    expect(await fetch(`http://site.test:${first.port}/`)).toBeNull();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('does not follow a redirect to another port or another scheme', async () => {
    const port = await serve(redirect('http://other.test:8080/'));
    const portFetch = fetcher(port);
    const { resolve, asked } = table({ 'site.test': ['127.0.0.1'], 'other.test': ['127.0.0.1'] });
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [port.port] });
    expect(await fetch(`http://site.test:${port.port}/`)).toBeNull();
    expect(asked).toEqual(['site.test']);
    expect(await portFetch(`http://site.test:${port.port}/`)).toBeNull();

    const scheme = await serve(redirect('ftp://other.test/file'));
    expect(await fetcher(scheme)(`http://site.test:${scheme.port}/`)).toBeNull();
    const credentials = await serve(redirect('http://user:pw@other.test/'));
    expect(await fetcher(credentials)(`http://site.test:${credentials.port}/`)).toBeNull();
  });

  it('follows three redirects and aborts at the fourth', async () => {
    const chain = (count: number) =>
      serve((req, res) => {
        const step = Number((req.url ?? '/0').slice(1));
        if (step < count) redirect(`/${step + 1}`)(req, res);
        else page('Arrived')(req, res);
      });
    const three = await chain(3);
    expect(await fetcher(three)(`http://site.test:${three.port}/0`)).toBe('Arrived');
    expect(three.hits).toHaveLength(4);
    const four = await chain(4);
    expect(await fetcher(four)(`http://site.test:${four.port}/0`)).toBeNull();
    expect(four.hits).toHaveLength(4); // the fourth redirect answer is the last request
  });

  it('gives no title for a redirect without a Location', async () => {
    const site = await serve((_req, res) => {
      res.writeHead(302);
      res.end();
    });
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBeNull();
  });
});

describe('the address check', () => {
  it('refuses a host with one public and one non-public record, and connects to nothing', async () => {
    const site = await serve(page('Mixed'));
    const { resolve } = table({ 'site.test': ['127.0.0.1', '10.0.0.1'] });
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [site.port] });
    expect(await fetch(`http://site.test:${site.port}/`)).toBeNull();
    expect(site.hits).toHaveLength(0);
  });

  it('refuses a host with no record at all, or a resolver that fails', async () => {
    const site = await serve(page('None'));
    const none = table({});
    expect(
      await create({ resolve: none.resolve, ports: [site.port] })(`http://site.test:${site.port}/`),
    ).toBeNull();
    const failing = create({
      resolve: () => Promise.reject(new Error('down')),
      ports: [site.port],
    });
    expect(await failing(`http://site.test:${site.port}/`)).toBeNull();
    expect(site.hits).toHaveLength(0);
  });

  it('refuses the site itself, in any spelling of its address', async () => {
    const site = await serve(page('Self'));
    for (const own of [['127.0.0.1'], ['::ffff:127.0.0.1'], ['::ffff:7f00:1']]) {
      const fetch = fetcher(site, { ownAddresses: () => Promise.resolve(own) });
      expect(await fetch(`http://site.test:${site.port}/`)).toBeNull();
    }
    expect(site.hits).toHaveLength(0);
    // Another own address does not matter.
    const other = fetcher(site, { ownAddresses: () => Promise.resolve(['203.0.113.9']) });
    expect(await other(`http://site.test:${site.port}/`)).toBe('Self');
  });

  it('refuses ports other than 80 and 443 before resolving', async () => {
    const { resolve } = table({ 'site.test': ['8.8.8.8'] });
    const fetch = create({ resolve });
    for (const url of [
      'http://site.test:8080/',
      'https://site.test:8443/',
      'http://site.test:22/',
      'http://site.test:65535/',
      'ftp://site.test/',
      'http://user:pw@site.test/',
    ]) {
      expect(await fetch(url), url).toBeNull();
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a malformed URL without throwing', async () => {
    const fetch = create({ resolve: () => Promise.resolve([]) });
    expect(await fetch('not a url')).toBeNull();
    expect(await fetch('')).toBeNull();
  });

  it('with the real policy refuses a server on 127.0.0.1, by literal and by name (the port is opened for the test)', async () => {
    const site = await serve(page('Local'));
    const production = create({ ports: [site.port] });
    expect(await production(`http://127.0.0.1:${site.port}/`)).toBeNull();
    expect(await production(`http://[::ffff:127.0.0.1]:${site.port}/`)).toBeNull();
    const named = create({
      ports: [site.port],
      resolve: () => Promise.resolve(['127.0.0.1']),
    });
    expect(await named(`http://site.test:${site.port}/`)).toBeNull();
    // With no options at all the port alone refuses it.
    expect(await create()(`http://127.0.0.1:${site.port}/`)).toBeNull();
    expect(site.hits).toHaveLength(0);
  });

  it('reads an IPv4 literal host without resolving it', async () => {
    const site = await serve(page('Literal'));
    const { resolve } = table({});
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [site.port] });
    expect(await fetch(`http://127.0.0.1:${site.port}/`)).toBe('Literal');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('strips the brackets of an IPv6 literal', async () => {
    let site: Site;
    try {
      site = await serve(page('Six'), '::1');
    } catch {
      return; // no IPv6 loopback on this machine
    }
    const { resolve } = table({});
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [site.port] });
    expect(await fetch(`http://[::1]:${site.port}/`)).toBe('Six');
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('pinning', () => {
  it('connects to the checked address and resolves the host once per hop', async () => {
    const site = await serve(page('Pinned'));
    // The name has no real address: only the pinned lookup can reach the server.
    const answers = [['127.0.0.1'], ['203.0.113.50'], ['10.0.0.1']];
    const resolve = vi.fn(() => Promise.resolve(answers.shift() ?? []));
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [site.port] });
    expect(await fetch(`http://rebind.invalid:${site.port}/`)).toBe('Pinned');
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(site.hits).toHaveLength(1);
  });

  it('connects to the first of several checked addresses', async () => {
    const site = await serve(page('First'));
    const resolve = () => Promise.resolve(['127.0.0.1', '8.8.8.8']);
    const fetch = create({ resolve, isPublicAddress: testPolicy, ports: [site.port] });
    expect(await fetch(`http://multi.invalid:${site.port}/`)).toBe('First');
  });
});

describe('no proxy', () => {
  let proxy: Site;
  const saved = { ...process.env };
  beforeEach(async () => {
    proxy = await serve(page('Proxy'));
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY']) {
      process.env[name] = `http://127.0.0.1:${proxy.port}`;
    }
    process.env['NODE_USE_ENV_PROXY'] = '1';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('ignores proxy variables: the proxy sees no connection, the site does', async () => {
    const site = await serve(page('Direct'));
    expect(await fetcher(site)(`http://site.test:${site.port}/`)).toBe('Direct');
    expect(proxy.hits).toHaveLength(0);
    expect(site.hits).toHaveLength(1);
  });
});

describe('fetches in flight', () => {
  it('lets 8 run, answers the ninth at once, and ends them with the deadline', async () => {
    const site = await serve(() => undefined);
    const fetch = fetcher(site, { timeoutMs: 2000 });
    const running = Array.from({ length: 8 }, () => fetch(`http://site.test:${site.port}/`));
    await vi.waitFor(() => {
      expect(site.hits).toHaveLength(8);
    });
    const started = performance.now();
    expect(await fetch(`http://site.test:${site.port}/`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
    expect(site.hits).toHaveLength(8);
    expect(await Promise.all(running)).toEqual(Array<null>(8).fill(null));
    // The slots are free again.
    const free = await serve(page('Again'));
    expect(await fetcher(free)(`http://site.test:${free.port}/`)).toBe('Again');
  });

  it('counts across fetchers: the limit is the process', async () => {
    const site = await serve(() => undefined);
    const a = fetcher(site, { timeoutMs: 500, maxInFlight: 2 });
    const b = fetcher(site, { timeoutMs: 500, maxInFlight: 2 });
    const running = [a(`http://site.test:${site.port}/`), b(`http://site.test:${site.port}/`)];
    await vi.waitFor(() => {
      expect(site.hits).toHaveLength(2);
    });
    expect(await a(`http://site.test:${site.port}/`)).toBeNull();
    expect(site.hits).toHaveLength(2);
    await Promise.all(running);
  });
});

describe('the debug log', () => {
  it('holds the reason and, for an error, its code; never the URL, host or address', async () => {
    const { logger, lines } = captureLogger();
    setLogger(logger);
    const closed = await serve(page('x'));
    const port = closed.port;
    await closed.close(); // nothing listens here now
    const refused = await serve(page('y'));
    const html = await serve(page('z', 'application/json'));
    const secret = 'secret-host-name.test';
    const { resolve } = table({ [secret]: ['127.0.0.1'], 'private.test': ['10.0.0.1'] });
    const options = {
      resolve,
      isPublicAddress: testPolicy,
      ports: [port, refused.port, html.port],
    };
    await create(options)(`http://${secret}:${port}/secret-path?token=abc`);
    await create(options)(`http://private.test:${refused.port}/secret-path`);
    await create(options)(`http://${secret}:${html.port}/secret-path`);
    await create(options)(`http://${secret}:8080/secret-path`);
    const reasons = lines.map((line) => line['reason']);
    expect(reasons).toEqual(['error', 'refused-address', 'not-html', 'refused-port']);
    expect(lines[0]?.['code']).toBe('ECONNREFUSED');
    for (const line of lines) {
      expect(line['level']).toBe(20);
      expect(Object.keys(line).sort()).toEqual(
        ['code', 'level', 'msg', 'reason', 'time'].filter((key) => key in line),
      );
    }
    const text = JSON.stringify(lines);
    for (const hidden of [secret, 'secret-path', 'token', '127.0.0.1', '10.0.0.1']) {
      expect(text).not.toContain(hidden);
    }
  });
});

describe('TLS', () => {
  it('checks the certificate by host name: SNI names the host, the connection is pinned, a self-signed certificate fails', async () => {
    const { logger, lines } = captureLogger();
    setLogger(logger);
    const names: (string | false)[] = [];
    let requests = 0;
    const tls = https.createServer(
      {
        key: readFileSync(new URL('../../test/tls/site.test.key', import.meta.url)),
        cert: readFileSync(new URL('../../test/tls/site.test.crt', import.meta.url)),
        SNICallback: (name, done) => {
          names.push(name);
          done(null, undefined);
        },
      },
      (_req, res) => {
        requests++;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<title>Secure</title>');
      },
    );
    tls.on('tlsClientError', () => undefined);
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    const port = (tls.address() as net.AddressInfo).port;
    try {
      const { resolve, asked } = table({ 'site.test': ['127.0.0.1'] });
      const title = await create({ resolve, isPublicAddress: testPolicy, ports: [port] })(
        `https://site.test:${port}/`,
      );
      expect(title).toBeNull();
      expect(names).toEqual(['site.test']);
      expect(asked).toEqual(['site.test']);
      expect(requests).toBe(0);
      expect(lines.map((line) => [line['reason'], line['code']])).toEqual([
        ['error', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
      ]);
    } finally {
      tls.close();
      tls.closeAllConnections();
    }
  });
});
