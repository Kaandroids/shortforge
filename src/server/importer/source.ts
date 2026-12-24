// The only file that talks to MySQL or MariaDB. It opens one read-only connection inside one
// consistent snapshot and issues SELECT statements only. Nothing the driver says reaches a caller:
// every failure becomes a `SourceError` that carries a sanitised code and nothing else.
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { connect, isIP, type LookupFunction } from 'node:net';
import { createConnection, type Connection } from 'mysql2/promise';
import { t } from '../../shared/strings.js';
import { safeCode } from './mapping.js';
import { isLocalAddress, type SourceTarget } from './source-url.js';

export class SourceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(t('importer.sourceErrorMessage'));
    this.name = 'SourceError';
    this.code = safeCode(code);
  }
}

export interface YourlsLink {
  keyword: string;
  url: string;
  /** `CHAR_LENGTH` of the trimmed URL, which may be longer than `url` (cut in SQL). */
  urlLength: number;
  title: string | null;
  timestamp: string;
  clicks: number;
}

export interface YourlsClick {
  clickId: number;
  clickTime: string;
  referrer: string;
  userAgent: string;
  ipAddress: string;
  countryCode: string;
}

export type SchemaProblem =
  | { kind: 'table'; table: string }
  | { kind: 'column'; table: string; column: string }
  | { kind: 'keyword-collation'; table: string }
  | { kind: 'keyword-length'; table: string }
  | { kind: 'shorturl-charset'; table: string };

export interface YourlsSource {
  /** Missing tables or columns, and a keyword column that is not case-sensitive; [] when the schema fits. */
  checkSchema(): Promise<SchemaProblem[]>;
  countLinks(): Promise<number>;
  /** Keyword order (binary); after: the last keyword of the previous page, or undefined. */
  readLinks(after: string | undefined, limit: number): Promise<YourlsLink[]>;
  /** The link with exactly this keyword, for the rename pass. */
  readLink(keyword: string): Promise<YourlsLink | undefined>;
  /** Log rows of exactly this keyword with a valid click time. */
  countClicks(keyword: string): Promise<number>;
  /** The next 1,000 valid clicks of exactly this keyword after afterId, in click_id order. */
  readClicks(keyword: string, afterId: number): Promise<YourlsClick[]>;
  /** Log rows whose keyword matches no link exactly. */
  countOrphans(): Promise<number>;
  close(): Promise<void>;
}

/** Resolves a host name to its addresses (an address answers itself). */
export type ResolveHost = (host: string) => Promise<string[]>;

export interface SourceOptions {
  target: SourceTarget;
  password: string | undefined;
  /** Already checked: `[A-Za-z0-9_]{0,64}`. */
  prefix: string;
  /** Test seam. Default: the system resolver (`dns.lookup`, every address). */
  resolveHost?: ResolveHost;
  /** Test seam: the limit of the lookup and of the connection, in milliseconds. Default 10,000. */
  connectTimeoutMs?: number;
}

const systemResolve: ResolveHost = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/**
 * The addresses to connect to, and whether the host is local. Without `ssl=verify` the host is
 * resolved before connecting, and the connection may go only to the addresses that were checked,
 * so a second lookup cannot lead elsewhere; the host is local only when every address it resolves
 * to is loopback or private. `ssl=verify` keeps the driver's own connection by name, which the
 * certificate check needs, and is never local.
 */
async function resolveTarget(
  target: SourceTarget,
  resolveHost: ResolveHost,
  timeoutMs: number,
): Promise<{ addresses: string[]; local: boolean } | undefined> {
  if (target.ssl?.mode === 'verify') return undefined;
  let addresses: string[];
  let timer: NodeJS.Timeout | undefined;
  try {
    // The resolver's own retries can take longer than the connection may: the lookup counts
    // against the same limit.
    addresses = await Promise.race([
      resolveHost(target.host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SourceError('ETIMEDOUT')), timeoutMs);
      }),
    ]);
  } catch (error) {
    throw wrap(error);
  } finally {
    clearTimeout(timer);
  }
  if (addresses.length === 0 || addresses.some((address) => isIP(address) === 0)) {
    throw new SourceError('ENOTFOUND');
  }
  const local = addresses.every(isLocalAddress);
  // ssl=required checks no certificate, so it is accepted for local hosts only (the URL check
  // refused other addresses and dotted names; a name without a dot is confirmed here).
  if (target.ssl?.mode === 'required' && !local) throw new SourceError('SSL_REQUIRED_PUBLIC');
  // No ssl at all: a host that is not local would carry the login and the whole click log in
  // clear text, so it is refused before any connection.
  if (target.ssl === undefined && !local) throw new SourceError('PLAINTEXT_PUBLIC');
  return { addresses, local };
}

/** A lookup for `net.connect` that answers only the addresses already checked. */
function pinnedLookup(addresses: readonly string[]): LookupFunction {
  const entries = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, entries);
      return;
    }
    const [first] = entries;
    callback(null, first?.address ?? '', first?.family);
  };
}

export const CLICK_PAGE_SIZE = 1000;
const CONNECT_TIMEOUT_MS = 10_000;
/** A statement that has sent nothing for this long ends the run (`PROTOCOL_SEQUENCE_TIMEOUT`). */
export const QUERY_TIMEOUT_MS = 60_000;
const prefixPattern = /^[A-Za-z0-9_]{0,64}$/;
const charsetPattern = /^[a-z0-9]{1,32}$/;

/** Raised inside the clear-text authentication plugin; the driver may change its `code`. */
class ClearTextRefused extends Error {}

function wrap(error: unknown): SourceError {
  if (error instanceof SourceError) return error;
  if (error instanceof ClearTextRefused) return new SourceError('AUTH_PLUGIN_REFUSED');
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return new SourceError(safeCode(code));
}

type Row = unknown[];

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return '';
}

function whole(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : 0;
}

function toLink(row: Row): YourlsLink {
  return {
    keyword: text(row[0]),
    url: text(row[1]),
    urlLength: whole(row[2]),
    title: row[3] === null || row[3] === undefined ? null : text(row[3]),
    timestamp: text(row[4]),
    clicks: whole(row[5]),
  };
}

function toClick(row: Row): YourlsClick {
  return {
    clickId: whole(row[0]),
    clickTime: text(row[1]),
    referrer: text(row[2]),
    userAgent: text(row[3]),
    ipAddress: text(row[4]),
    countryCode: text(row[5]),
  };
}

function limitOf(value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError('limit out of range');
  }
  return value;
}

/** Opens the connection and starts the read-only snapshot. Throws `SourceError` only. */
export async function openYourlsSource(options: SourceOptions): Promise<YourlsSource> {
  return (await openWithRaw(options)).source;
}

/**
 * Test seam: the source together with a function that sends any statement on the same
 * connection, so that a test can show that the session refuses a write.
 */
export async function openYourlsSourceForTest(
  options: SourceOptions,
  queryTimeoutMs = QUERY_TIMEOUT_MS,
): Promise<{ source: YourlsSource; raw: (sql: string) => Promise<void> }> {
  return openWithRaw(options, queryTimeoutMs);
}

async function openWithRaw(
  options: SourceOptions,
  queryTimeoutMs = QUERY_TIMEOUT_MS,
): Promise<{ source: YourlsSource; raw: (sql: string) => Promise<void> }> {
  const { target, prefix } = options;
  if (!prefixPattern.test(prefix)) throw new SourceError('INVALID_PREFIX');
  let refused = false;
  let ssl: { rejectUnauthorized: boolean; ca?: Buffer } | undefined;
  if (target.ssl?.mode === 'required') ssl = { rejectUnauthorized: false };
  if (target.ssl?.mode === 'verify') {
    ssl = { rejectUnauthorized: true };
    if (target.ssl.ca !== undefined) {
      try {
        ssl.ca = readFileSync(target.ssl.ca);
      } catch {
        throw new SourceError('CA_UNREADABLE');
      }
    }
  }

  const timeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const resolved = await resolveTarget(target, options.resolveHost ?? systemResolve, timeoutMs);

  let connection: Connection;
  try {
    connection = await createConnection({
      host: target.host,
      port: target.port,
      user: target.user,
      database: target.database,
      ...(options.password === undefined ? {} : { password: options.password }),
      connectTimeout: timeoutMs,
      multipleStatements: false,
      flags: ['-LOCAL_FILES'],
      charset: 'utf8mb4',
      dateStrings: true,
      rowsAsArray: true,
      disableEval: true,
      supportBigNumbers: true,
      ...(ssl === undefined ? {} : { ssl }),
      ...(resolved === undefined
        ? {}
        : {
            stream: () =>
              connect({
                host: target.host,
                port: target.port,
                noDelay: true,
                lookup: pinnedLookup(resolved.addresses),
              }),
          }),
      // Without TLS, caching_sha2_password fetches the server's key over the plain connection,
      // which the driver refuses unless asked. It is asked only when every address of the host
      // is loopback or private (the same machine, a Docker network or a tunnel); a remote host
      // needs ssl=verify.
      allowPublicKeyRetrieval: ssl === undefined && resolved?.local === true,
      authPlugins: {
        // A server, or a machine in the middle, that asks for the password in clear text gets
        // nothing.
        mysql_clear_password: () => () => {
          refused = true;
          throw new ClearTextRefused();
        },
      },
    });
  } catch (error) {
    throw refused ? new SourceError('AUTH_PLUGIN_REFUSED') : wrap(error);
  }

  let broken: SourceError | undefined;
  connection.on('error', (error: unknown) => {
    broken = wrap(error);
  });

  // Statements still waiting for an answer: close() does not wait for them.
  let pending = 0;
  const query = async (sql: string, values: unknown[] = []): Promise<Row[]> => {
    if (broken !== undefined) throw broken;
    pending += 1;
    try {
      const [rows] = await connection.query({
        sql,
        values,
        rowsAsArray: true,
        timeout: queryTimeoutMs,
      });
      return Array.isArray(rows) ? (rows as Row[]) : [];
    } catch (error) {
      const wrapped = wrap(error);
      // After a timeout the server may still answer the statement: the connection is unusable.
      if (wrapped.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
        broken = wrapped;
        connection.destroy();
      }
      throw wrapped;
    } finally {
      pending -= 1;
    }
  };

  try {
    await query('SET SESSION TRANSACTION READ ONLY');
    await query('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
  } catch (error) {
    connection.destroy();
    throw error;
  }

  const urlTable = `\`${prefix}url\``;
  const logTable = `\`${prefix}log\``;
  const linkColumns =
    'LEFT(keyword, 101), LEFT(TRIM(url), 2049), CHAR_LENGTH(TRIM(url)), LEFT(title, 1000), `timestamp`, clicks';
  // How a log row is matched to the exact keyword: set by checkSchema from the column's own
  // character set, so that case is exact also in an upgraded, case-insensitive table. The bytes
  // are compared, not the column under a `_bin` collation: MySQL 8.4 folds
  // `shorturl = CONVERT(? USING cs) COLLATE cs_bin` into the index lookup `shorturl = ?` and
  // drops it, so a COUNT(*) on a case-insensitive column counted `abc`, `ABC` and `Abc` together.
  let logCharset: string | undefined;
  const exactMatch = (): string => {
    if (logCharset === undefined) throw new SourceError('SCHEMA_NOT_CHECKED');
    return (
      'shorturl = ? AND CHAR_LENGTH(shorturl) = CHAR_LENGTH(?) ' +
      `AND CAST(shorturl AS BINARY) = CAST(CONVERT(? USING ${logCharset}) AS BINARY)`
    );
  };

  const source: YourlsSource = {
    async checkSchema() {
      const wanted: Record<string, readonly string[]> = {
        [`${prefix}url`]: ['keyword', 'url', 'title', 'timestamp', 'clicks'],
        [`${prefix}log`]: [
          'click_id',
          'click_time',
          'shorturl',
          'referrer',
          'user_agent',
          'ip_address',
          'country_code',
        ],
      };
      const rows = await query(
        'SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, ' +
          'CHARACTER_SET_NAME AS character_set, COLLATION_NAME AS collation_name, ' +
          'CHARACTER_MAXIMUM_LENGTH AS max_length ' +
          'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)',
        [`${prefix}url`, `${prefix}log`],
      );
      const found = new Map<
        string,
        Map<string, { charset: string; collation: string; length: number }>
      >();
      for (const row of rows) {
        const table = text(row[0]).toLowerCase();
        const columns =
          found.get(table) ??
          new Map<string, { charset: string; collation: string; length: number }>();
        columns.set(text(row[1]).toLowerCase(), {
          charset: text(row[2]),
          collation: text(row[3]),
          length: whole(row[4]),
        });
        found.set(table, columns);
      }
      const problems: SchemaProblem[] = [];
      for (const [table, columns] of Object.entries(wanted)) {
        const present = found.get(table.toLowerCase());
        if (present === undefined) {
          problems.push({ kind: 'table', table });
          continue;
        }
        for (const column of columns) {
          if (!present.has(column)) problems.push({ kind: 'column', table, column });
        }
      }
      const keyword = found.get(`${prefix}url`.toLowerCase())?.get('keyword');
      if (keyword !== undefined && !/_bin$/.test(keyword.collation)) {
        problems.push({ kind: 'keyword-collation', table: `${prefix}url` });
      }
      if (keyword !== undefined && keyword.length > 100) {
        problems.push({ kind: 'keyword-length', table: `${prefix}url` });
      }
      const shorturl = found.get(`${prefix}log`.toLowerCase())?.get('shorturl');
      if (shorturl !== undefined) {
        if (charsetPattern.test(shorturl.charset)) logCharset = shorturl.charset;
        else problems.push({ kind: 'shorturl-charset', table: `${prefix}log` });
      }
      return problems;
    },

    async countLinks() {
      const [row] = await query(`SELECT COUNT(*) FROM ${urlTable}`);
      return whole(row?.[0]);
    },

    async readLinks(after, limit) {
      const size = limitOf(limit, 1000);
      const rows =
        after === undefined
          ? await query(`SELECT ${linkColumns} FROM ${urlTable} ORDER BY keyword LIMIT ${size}`)
          : await query(
              `SELECT ${linkColumns} FROM ${urlTable} WHERE keyword > ? ORDER BY keyword LIMIT ${size}`,
              [after],
            );
      return rows.map(toLink);
    },

    async readLink(keyword) {
      const [row] = await query(
        `SELECT ${linkColumns} FROM ${urlTable} WHERE keyword = ? AND CHAR_LENGTH(keyword) = CHAR_LENGTH(?)`,
        [keyword, keyword],
      );
      return row === undefined ? undefined : toLink(row);
    },

    async countClicks(keyword) {
      const [row] = await query(
        `SELECT COUNT(*) FROM ${logTable} WHERE ${exactMatch()} AND click_time >= '1970-01-01 00:00:00'`,
        [keyword, keyword, keyword],
      );
      return whole(row?.[0]);
    },

    async readClicks(keyword, afterId) {
      const rows = await query(
        'SELECT click_id, click_time, LEFT(referrer, 200), LEFT(user_agent, 512), ' +
          'LEFT(ip_address, 45), LEFT(country_code, 2) ' +
          `FROM ${logTable} WHERE ${exactMatch()} AND click_time >= '1970-01-01 00:00:00' ` +
          `AND click_id > ? ORDER BY click_id LIMIT ${CLICK_PAGE_SIZE}`,
        [keyword, keyword, keyword, Math.max(0, Math.trunc(afterId))],
      );
      return rows.map(toClick);
    },

    async countOrphans() {
      if (logCharset === undefined) throw new SourceError('SCHEMA_NOT_CHECKED');
      // A join, not NOT EXISTS: MariaDB caches the result of a correlated subquery by the value of
      // the outer column, and under the PAD SPACE collation `abc ` and `abc` are one value.
      const [row] = await query(
        `SELECT COUNT(*) FROM ${logTable} l LEFT JOIN ${urlTable} u ON u.keyword = l.shorturl ` +
          'AND CHAR_LENGTH(u.keyword) = CHAR_LENGTH(l.shorturl) ' +
          `AND CAST(l.shorturl AS BINARY) = CAST(CONVERT(u.keyword USING ${logCharset}) AS BINARY) ` +
          'WHERE u.keyword IS NULL',
      );
      return whole(row?.[0]);
    },

    async close() {
      // A statement still running (the run was interrupted while it waited) or a broken
      // connection: end() would wait for it, so the connection is dropped at once.
      if (pending > 0 || broken !== undefined) {
        connection.destroy();
        return;
      }
      try {
        await connection.end();
      } catch {
        connection.destroy();
      }
    },
  };

  return {
    source,
    raw: async (sql) => {
      await query(sql);
    },
  };
}
