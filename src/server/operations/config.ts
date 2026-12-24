import { isIP } from 'node:net';
import { z } from 'zod';
import { t, type StringKey } from '../../shared/strings.js';

// The configuration is the environment, read once at startup. Booleans and integers are parsed
// with word and digit checks, not z.coerce, so `KEYWORD_LENGTH=6.5` and `PUBLIC_STATS=1` are
// errors. Every message comes from the string catalogue, so no value can reach the output.

export const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
export type LogLevel = (typeof logLevels)[number];

export interface Config {
  readonly publicUrl: string;
  readonly databaseUrl: string;
  readonly siteTimezone: string;
  readonly clickRetentionDays: number;
  readonly publicStats: boolean;
  readonly allowDuplicateUrls: boolean;
  readonly keywordLength: number;
  readonly trustProxy: readonly string[];
  /** True when `TRUST_PROXY` is unset or empty, so no proxy is trusted. */
  readonly trustProxyIsDefault: boolean;
  readonly corsOrigins: readonly string[];
  readonly homeUrl: string | undefined;
  readonly logLevel: LogLevel;
}

export type ConfigResult = { ok: true; config: Config } | { ok: false; message: string };

/** A parser returns the value, or undefined when the text breaks the rule. */
type Parser<T> = (text: string) => T | undefined;

function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

const parseHttpUrl: Parser<URL> = (text) => {
  const url = parseUrl(text);
  return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url : undefined;
};

const parsePublicUrl: Parser<string> = (text) => {
  const url = parseHttpUrl(text);
  if (!url || url.username !== '' || url.password !== '') return undefined;
  if (text.includes('?') || text.includes('#')) return undefined;
  // What follows the host must be nothing or one slash.
  const afterScheme = text.slice(text.indexOf('//') + 2);
  const slash = afterScheme.search(/[/\\]/);
  const rest = slash === -1 ? '' : afterScheme.slice(slash);
  return rest === '' || rest === '/' ? url.origin : undefined;
};

const parseDatabaseUrl: Parser<string> = (text) => {
  const url = parseUrl(text);
  return url && (url.protocol === 'postgres:' || url.protocol === 'postgresql:') ? text : undefined;
};

const parseTimezone: Parser<string> = (text) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: text });
    return text;
  } catch {
    return undefined;
  }
};

function integerBetween(min: number, max: number): Parser<number> {
  return (text) => {
    if (!/^\d{1,6}$/.test(text)) return undefined;
    const value = Number(text);
    return value >= min && value <= max ? value : undefined;
  };
}

const parseBoolean: Parser<boolean> = (text) => {
  const word = text.toLowerCase();
  return word === 'true' ? true : word === 'false' ? false : undefined;
};

function parseAddressOrRange(text: string): string | undefined {
  const [address, prefix, ...extra] = text.split('/');
  if (address === undefined || extra.length > 0) return undefined;
  const version = isIP(address);
  if (version === 0) return undefined;
  if (prefix === undefined) return text;
  if (!/^\d{1,3}$/.test(prefix)) return undefined;
  // Prefix 0 would trust every client, so it is refused.
  const bits = Number(prefix);
  return bits >= 1 && bits <= (version === 4 ? 32 : 128) ? text : undefined;
}

function parseList<T>(parseItem: (item: string) => T | undefined): Parser<T[]> {
  return (text) => {
    const items: T[] = [];
    for (const raw of text.split(',')) {
      const item = parseItem(raw.trim());
      if (item === undefined) return undefined;
      items.push(item);
    }
    return items;
  };
}

const parseTrustProxy: Parser<string[]> = (text) =>
  text === 'none' ? [] : parseList(parseAddressOrRange)(text);

const parseCorsOrigins: Parser<string[]> = (text) =>
  text === ''
    ? []
    : parseList((item) => {
        const url = parseHttpUrl(item);
        return url && url.origin === item ? item : undefined;
      })(text);

// The parsed form, so that `Location` is always valid ASCII (punycode host, encoded path). A
// credential in the address is refused, as for PUBLIC_URL.
const parseHomeUrl: Parser<string> = (text) => {
  const url = parseHttpUrl(text);
  return url && url.username === '' && url.password === '' ? url.href : undefined;
};

const parseLogLevel: Parser<LogLevel> = (text) => logLevels.find((level) => level === text);

/** Trims the value; unset and empty both give the default (undefined when there is none). */
function orDefault(fallback: string | undefined): (value: unknown) => unknown {
  return (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text === '' ? fallback : text;
  };
}

/** The schema of one variable. An issue's path is the variable; its message is never shown. */
function text<T>(parse: Parser<T>) {
  return z.string().transform((value, ctx): T => {
    const parsed = parse(value);
    if (parsed === undefined) {
      ctx.issues.push({ code: 'custom', message: 'invalid', input: undefined });
      return z.NEVER;
    }
    return parsed;
  });
}

function variable<T>(parse: Parser<T>, fallback?: string) {
  return z.preprocess(orDefault(fallback), text(parse));
}

function optionalVariable<T>(parse: Parser<T>) {
  return z.preprocess(orDefault(undefined), text(parse).optional());
}

/** Unset trusts no proxy: a forged `X-Forwarded-For` is never believed by default. */
const defaultTrustProxy = 'none';

/** The eleven variables and nothing else: the key set is part of the contract (and of a test). */
export const envSchema = z.object({
  PUBLIC_URL: variable(parsePublicUrl),
  DATABASE_URL: variable(parseDatabaseUrl),
  SITE_TIMEZONE: variable(parseTimezone, 'UTC'),
  CLICK_RETENTION_DAYS: variable(integerBetween(0, 3650), '180'),
  PUBLIC_STATS: variable(parseBoolean, 'true'),
  ALLOW_DUPLICATE_URLS: variable(parseBoolean, 'false'),
  KEYWORD_LENGTH: variable(integerBetween(1, 100), '6'),
  TRUST_PROXY: variable(parseTrustProxy, defaultTrustProxy),
  CORS_ORIGINS: variable(parseCorsOrigins, ''),
  HOME_URL: optionalVariable(parseHomeUrl),
  LOG_LEVEL: variable(parseLogLevel, 'info'),
});

type VariableName = keyof typeof envSchema.shape;

/** The names of the eleven variables, for the checks of the Compose file and the README. */
export const VARIABLE_NAMES = Object.keys(envSchema.shape) as VariableName[];

function isVariableName(name: unknown): name is VariableName {
  return typeof name === 'string' && VARIABLE_NAMES.some((known) => known === name);
}

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value) as unknown[]) {
    if (typeof child === 'object' && child !== null) deepFreeze(child);
  }
  return Object.freeze(value);
}

/** Reads the eleven variables from `env`. The message never contains a value. */
export function parseConfig(env: Record<string, string | undefined>): ConfigResult {
  const input: Record<string, string | undefined> = {};
  for (const name of VARIABLE_NAMES) input[name] = env[name];
  const result = envSchema.safeParse(input);

  if (!result.success) {
    const faulty = new Set<VariableName>();
    for (const issue of result.error.issues) {
      const name = issue.path[0];
      if (isVariableName(name)) faulty.add(name);
    }
    const issues = VARIABLE_NAMES.filter((name) => faulty.has(name)).map((name) =>
      (env[name] ?? '').trim() === ''
        ? t('config.error.required', { name })
        : t(`config.error.${name}` satisfies StringKey),
    );
    if (issues.length === 0) return { ok: false, message: t('config.error.unknown') };
    return { ok: false, message: t('config.error.summary', { issues: issues.join('; ') }) };
  }

  const v = result.data;
  const config: Config = {
    publicUrl: v.PUBLIC_URL,
    databaseUrl: v.DATABASE_URL,
    siteTimezone: v.SITE_TIMEZONE,
    clickRetentionDays: v.CLICK_RETENTION_DAYS,
    publicStats: v.PUBLIC_STATS,
    allowDuplicateUrls: v.ALLOW_DUPLICATE_URLS,
    keywordLength: v.KEYWORD_LENGTH,
    trustProxy: v.TRUST_PROXY,
    trustProxyIsDefault: (env.TRUST_PROXY ?? '').trim() === '',
    corsOrigins: v.CORS_ORIGINS,
    homeUrl: v.HOME_URL,
    logLevel: v.LOG_LEVEL,
  };
  return { ok: true, config: deepFreeze(config) };
}

let current: Config | undefined;

/** Parses and stores the configuration; the message of a failure is for the operator. */
export function initConfig(env: Record<string, string | undefined>): ConfigResult {
  const result = parseConfig(env);
  if (result.ok) current = result.config;
  return result;
}

/** The configuration stored by `initConfig`. Throws when called before it. */
export function getConfig(): Config {
  if (current === undefined) throw new Error('getConfig was called before initConfig');
  return current;
}
