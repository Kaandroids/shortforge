import { describe, expect, it, vi } from 'vitest';
import { captureLogger } from '../test/capture-logger.js';
import { createLogger, logRequest, serializeErr } from './logger.js';

describe('getLogger', () => {
  it('throws before setLogger and returns the logger after it', async () => {
    vi.resetModules();
    const { createLogger, getLogger, setLogger } = await import('./logger.js');
    expect(() => getLogger()).toThrow('before setLogger');
    const logger = createLogger('fatal');
    setLogger(logger);
    expect(getLogger()).toBe(logger);
  });
});

/** An error shaped like pg's DatabaseError: it holds the message, the detail and the row values. */
function pgError(): Error {
  const error = new Error('duplicate key value violates unique constraint "settings_pkey"');
  error.stack = `error: duplicate key value violates unique constraint\n    at Parser.parseErrorMessage (/app/pg-protocol.js:1:1)\n    at Client.query (/app/pg.js:2:2)`;
  return Object.assign(error, {
    severity: 'ERROR',
    code: '23505',
    constraint: 'settings_pkey',
    detail: 'Key (key)=(leak-probe) already exists.',
    where: 'leak-probe-where',
    table: 'settings',
  });
}

/** An error shaped like drizzle's query error: the message holds the SQL and the parameters. */
function drizzleError(): Error {
  const error = new Error(
    'Failed query: INSERT INTO settings\nVALUES ($1)\nparams: leak-probe-param',
    { cause: pgError() },
  );
  error.stack = `${error.message}\n    at NodePgPreparedQuery.queryWithCache (/app/d.js:1:1)`;
  return Object.assign(error, { query: 'INSERT leak-probe-sql', params: ['leak-probe-param'] });
}

describe('serializeErr', () => {
  it('keeps class, code and constraint of a pg-shaped error, and loses the message and detail', () => {
    const out = serializeErr(pgError());
    expect(out).toMatchObject({ code: '23505', constraint: 'settings_pkey' });
    expect(out).not.toHaveProperty('message');
    const text = JSON.stringify(out);
    for (const probe of ['leak-probe', 'duplicate key', 'Key (key)']) {
      expect(text).not.toContain(probe);
    }
    expect(out['stack']).toBe(
      'Error\n    at Parser.parseErrorMessage (/app/pg-protocol.js:1:1)\n    at Client.query (/app/pg.js:2:2)',
    );
  });

  it('loses the SQL, the parameters and a multi-line message of a drizzle-shaped error', () => {
    const out = serializeErr(drizzleError());
    const text = JSON.stringify(out);
    for (const probe of ['leak-probe', 'Failed query', 'INSERT', 'VALUES', 'params']) {
      expect(text).not.toContain(probe);
    }
    expect(out['stack']).toContain('at NodePgPreparedQuery.queryWithCache');
    expect(out['cause']).toMatchObject({ code: '23505', constraint: 'settings_pkey' });
  });

  it('keeps the message and the stack of a plain error', () => {
    const out = serializeErr(new TypeError('plain-message'));
    expect(out).toMatchObject({ type: 'TypeError', message: 'plain-message' });
    expect(out['stack']).toContain('plain-message');
  });

  it('does not take a Node code such as EPIPE for an SQLSTATE', () => {
    const out = serializeErr(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(out).toMatchObject({ code: 'EPIPE', message: 'write EPIPE' });
  });

  it('serialises a cause by the same rules, at most five levels, and survives a cycle', () => {
    let error: Error = new Error('level-0');
    for (let level = 1; level < 8; level++) error = new Error(`level-${level}`, { cause: error });
    let depth = 0;
    for (let node: Record<string, unknown> | undefined = serializeErr(error); node;) {
      depth++;
      node = node['cause'] as Record<string, unknown> | undefined;
    }
    expect(depth).toBe(5);
    const cyclic = new Error('a');
    cyclic.cause = cyclic;
    expect(() => serializeErr(cyclic)).not.toThrow();
  });

  it('writes nothing of a value that is not an error', () => {
    expect(serializeErr('secret text')).toEqual({ type: 'NonError' });
  });
});

describe('logger', () => {
  it('writes the err, req and res serializers on every line, and no pid or hostname', () => {
    const { logger, lines } = captureLogger();
    logger.error(
      {
        err: pgError(),
        req: {
          method: 'GET',
          url: '/x?probe=q1',
          ip: '198.51.100.9',
          headers: { cookie: 'c', 'user-agent': 'ua' },
          routeOptions: { url: '/x' },
        },
        res: { statusCode: 500, headers: { 'set-cookie': 's' } },
      },
      'request failed',
    );
    expect(lines[0]).toMatchObject({
      req: { method: 'GET', route: '/x' },
      res: { status: 500 },
      msg: 'request failed',
    });
    expect(lines[0]).not.toHaveProperty('pid');
    expect(lines[0]).not.toHaveProperty('hostname');
    expect(typeof lines[0]?.['time']).toBe('string');
    const text = JSON.stringify(lines);
    for (const probe of ['198.51.100.9', 'probe=q1', 'cookie', 'user-agent', 'leak-probe']) {
      expect(text).not.toContain(probe);
    }
  });

  it('leaves a database error message out of msg for logger.error(err)', () => {
    const { logger, lines } = captureLogger();
    logger.error(pgError());
    expect(lines[0]?.['msg']).toBe('Error');
    expect(JSON.stringify(lines)).not.toContain('duplicate key');
  });

  it('leaves it out for logger.error({ err }, err.message), as Fastify logs it', () => {
    const { logger, lines } = captureLogger();
    const error = drizzleError();
    logger.error({ err: error }, error.message);
    expect(lines[0]?.['msg']).toBe('Error');
    expect(JSON.stringify(lines)).not.toContain('leak-probe');
    expect(JSON.stringify(lines)).not.toContain('Failed query');
  });

  it('keeps a fixed message, and the message of a plain error', () => {
    const { logger, lines } = captureLogger();
    logger.error({ err: pgError() }, 'request failed');
    logger.error(new Error('plain-message'));
    expect(lines[0]?.['msg']).toBe('request failed');
    expect(lines[1]?.['msg']).toBe('plain-message');
  });

  it('keeps a fixed message with a database error as the first argument', () => {
    const { logger, lines } = captureLogger();
    logger.error(pgError(), 'migration failed');
    expect(lines[0]?.['msg']).toBe('migration failed');
    expect(JSON.stringify(lines)).not.toContain('duplicate key');
  });

  it('replaces a message that is, or contains, the database error message', () => {
    const { logger, lines } = captureLogger();
    const error = pgError();
    logger.error({ err: error }, '%s', error.message);
    logger.error({ err: error }, `failed: ${error.message}`);
    logger.error({ err: error }, 'x %s', error.message);
    expect(lines.map((line) => line['msg'])).toEqual(['Error', 'Error', 'Error']);
    expect(JSON.stringify(lines)).not.toContain('duplicate key');
  });

  it('applies at every level', () => {
    const lines: string[] = [];
    const logger = createLogger('trace', { write: (chunk: string) => void lines.push(chunk) });
    logger.trace({ err: pgError() }, 'x');
    logger.debug({ err: pgError() }, 'x');
    expect(lines.join('')).not.toContain('leak-probe');
  });
});

describe('logRequest', () => {
  function exchange(status: number, route: string | undefined, is404 = false) {
    const { logger, lines } = captureLogger();
    logRequest({
      request: { method: 'GET', is404, routeOptions: { url: route }, log: logger },
      reply: { statusCode: status, elapsedTime: 1.5 },
    });
    return lines[0] ?? {};
  }

  it('writes exactly method, route, status and duration', () => {
    const line = exchange(200, '/things/:id');
    expect(Object.keys(line).sort()).toEqual(
      ['durationMs', 'level', 'method', 'msg', 'route', 'status', 'time'].sort(),
    );
    expect(line).toMatchObject({
      msg: 'request',
      route: '/things/:id',
      status: 200,
      durationMs: 1.5,
    });
  });

  it('writes a null route for an unmatched path', () => {
    expect(exchange(404, '*', true)['route']).toBeNull();
  });

  it.each([
    [500, 50],
    [503, 50],
    [401, 40],
    [403, 40],
    [429, 40],
    [404, 30],
    [200, 30],
  ])('logs status %i at level %i', (status, level) => {
    expect(exchange(status, '/x')['level']).toBe(level);
  });

  it('logs a healthy /healthz at debug and a failing one at error', () => {
    expect(exchange(200, '/healthz')['level']).toBe(20);
    expect(exchange(503, '/healthz')['level']).toBe(30 + 10 + 10);
  });
});
