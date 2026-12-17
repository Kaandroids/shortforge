import pino from 'pino';
import { t } from '../../shared/strings.js';
import type { LogLevel } from './config.js';

export type Logger = pino.Logger;

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

function stringField(error: Fields, key: string): string | undefined {
  const value = error[key];
  return typeof value === 'string' ? value : undefined;
}

// A PostgreSQL SQLSTATE: five upper-case letters or digits, at least one digit (so that Node's
// own `EPIPE` is not taken for one).
const sqlState = /^(?=.*\d)[0-9A-Z]{5}$/;

/**
 * A database error is one whose message can hold SQL, parameters or row values: pg's error (it
 * has a `severity` or a SQLSTATE `code`) and drizzle's query error (it has `query` or `params`).
 */
export function isDatabaseError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = stringField(error, 'code');
  return (
    typeof error['severity'] === 'string' ||
    (code !== undefined && sqlState.test(code)) ||
    'query' in error ||
    'params' in error
  );
}

const networkProperties = ['host', 'hostname', 'address', 'port', 'syscall'] as const;
const sensitiveCode =
  /^(ERR_TLS_|ERR_SSL_|ERR_OSSL_|ECONN|EAI_|ETIMEDOUT|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|CERT_HAS_EXPIRED$|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$)/;
export const loggableCode = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * An error whose message can hold a MySQL user or host, a host name or an address: the error of
 * `mysql2` (`sqlState`, `sqlMessage`, or `errno` with `fatal`), a Node.js network or system error
 * (`fatal`, `host`, `hostname`, `address`, `port` or `syscall`), and a TLS error or a network
 * error by its code.
 */
export function isDriverOrNetworkError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = stringField(error, 'code');
  return (
    'sqlState' in error ||
    'sqlMessage' in error ||
    ('errno' in error && 'fatal' in error) ||
    'fatal' in error ||
    networkProperties.some((name) => name in error) ||
    (code !== undefined && sensitiveCode.test(code))
  );
}

/** Whether the message of this error is never logged. */
export function hasSensitiveMessage(error: unknown): boolean {
  return isDatabaseError(error) || isDriverOrNetworkError(error);
}

function className(error: Fields): string {
  const constructor: unknown = error.constructor;
  const constructorName = typeof constructor === 'function' ? constructor.name : undefined;
  if (typeof constructorName === 'string' && constructorName !== '') return constructorName;
  return stringField(error, 'name') ?? 'Error';
}

const stackLine = /^\s+at /;
const maxCauseLevels = 5;

function serializeError(error: unknown, level: number, seen: Set<unknown>): Fields {
  if (!isRecord(error)) return { type: 'NonError' };
  const type = className(error);
  const result: Fields = { type };
  const code = stringField(error, 'code');
  if (code !== undefined && loggableCode.test(code)) result['code'] = code;
  const constraint = stringField(error, 'constraint');
  if (constraint !== undefined) result['constraint'] = constraint;
  const stack = stringField(error, 'stack');
  if (hasSensitiveMessage(error)) {
    // The message of a database, driver, network or TLS error, which may span lines, is never
    // kept: the stack is rebuilt from its `at` lines only.
    result['stack'] = [
      type,
      ...(stack ?? '').split('\n').filter((line) => stackLine.test(line)),
    ].join('\n');
  } else {
    const message = stringField(error, 'message');
    if (message !== undefined) result['message'] = message;
    result['stack'] = stack ?? type;
  }
  seen.add(error);
  const cause = error['cause'];
  if (cause !== undefined && level < maxCauseLevels && !seen.has(cause)) {
    result['cause'] = serializeError(cause, level + 1, seen);
  }
  return result;
}

/**
 * The `err` serializer: class, code, constraint and stack. The message of a database, driver,
 * network or TLS error is dropped at every level of the cause chain.
 */
export function serializeErr(error: unknown): Fields {
  return serializeError(error, 1, new Set());
}

/** The `req` serializer: method and route pattern only. */
export function serializeReq(request: unknown): Fields {
  if (!isRecord(request)) return {};
  const options = request['routeOptions'];
  const url = isRecord(options) ? options['url'] : undefined;
  const unmatched = request['is404'] === true;
  return {
    method: stringField(request, 'method'),
    route: !unmatched && typeof url === 'string' ? url : null,
  };
}

/** The `res` serializer: the status only. */
export function serializeRes(response: unknown): Fields {
  if (!isRecord(response)) return {};
  return { status: response['statusCode'] };
}

/**
 * Serializers never see the message text, so a database error's message is kept out of `msg`
 * here. The caller's fixed message is kept when it is a non-empty string that neither equals nor
 * contains the error's message; otherwise `msg` is the error's class name. Extra format arguments
 * are never forwarded for a database error, so `'%s', err.message` cannot leak.
 */
function fixedMessage(error: Fields, args: unknown[]): string {
  const [, text, ...rest] = args;
  const message = stringField(error, 'message');
  const safe =
    rest.length === 0 &&
    typeof text === 'string' &&
    text !== '' &&
    (message === undefined || message === '' || (text !== message && !text.includes(message)));
  return safe ? text : className(error);
}

function replaceDatabaseMessage(args: unknown[]): unknown[] {
  const [first] = args;
  if (first instanceof Error) {
    if (hasSensitiveMessage(first)) {
      return [{ err: first }, fixedMessage(first as unknown as Fields, args)];
    }
    return args;
  }
  if (!isRecord(first)) return args;
  const error = first['err'];
  if (!hasSensitiveMessage(error) || !isRecord(error)) return args;
  return [first, fixedMessage(error, args)];
}

/** A JSON logger at `level`, on standard output unless a `stream` is given (tests). */
export function createLogger(level: LogLevel, stream?: pino.DestinationStream): Logger {
  const options: pino.LoggerOptions = {
    level,
    base: undefined,
    messageKey: 'msg',
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { err: serializeErr, req: serializeReq, res: serializeRes },
    hooks: {
      logMethod(args, method) {
        method.apply(this, replaceDatabaseMessage(args) as Parameters<typeof method>);
      },
    },
  };
  return stream === undefined ? pino(options) : pino(options, stream);
}

let current: Logger | undefined;

export function setLogger(logger: Logger): void {
  current = logger;
}

/** The logger set by the first startup step. Throws when called before `setLogger`. */
export function getLogger(): Logger {
  if (current === undefined) throw new Error('getLogger was called before setLogger');
  return current;
}

/** The parts of a request and reply that the request log line reads. */
export interface LoggedExchange {
  request: {
    method: string;
    is404?: boolean;
    routeOptions: { url?: string | undefined };
    log: Pick<Logger, 'error' | 'warn' | 'info' | 'debug'>;
  };
  reply: { statusCode: number; elapsedTime: number };
}

/**
 * The one request log line: method, route pattern, status and duration. Nothing else: no URL,
 * query string, address, user agent, cookie or authorization header.
 */
export function logRequest({ request, reply }: LoggedExchange): void {
  const status = reply.statusCode;
  const route = request.is404 === true ? null : (request.routeOptions.url ?? null);
  const fields = {
    method: request.method,
    route,
    status,
    durationMs: Math.round(reply.elapsedTime * 1000) / 1000,
  };
  const message = t('logger.request');
  if (status >= 500) request.log.error(fields, message);
  else if (status === 401 || status === 403 || status === 429) request.log.warn(fields, message);
  else if (route === '/healthz' && status === 200) request.log.debug(fields, message);
  else request.log.info(fields, message);
}
