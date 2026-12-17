// A YOURLS database for the importer tests: the table definitions of YOURLS 1.10 (and the variant
// of an installation upgraded from before 1.7), a database and a SELECT-only user created on a
// real MariaDB or MySQL server, and the rows to read. Nothing here writes a password to a file:
// the server URLs come from the environment and the user's password lives in memory.
import { randomBytes } from 'node:crypto';
import { createConnection, type Connection } from 'mysql2/promise';
import { describe, it } from 'vitest';

export type YourlsEngine = 'mariadb' | 'mysql';

export interface YourlsEngineConfig {
  name: YourlsEngine;
  /** The administrator's connection URL of the server (holds a throwaway password). */
  adminUrl: string;
}

const variables: Record<YourlsEngine, string> = {
  mariadb: 'YOURLS_TEST_MYSQL_URL',
  mysql: 'YOURLS_TEST_MYSQL8_URL',
};
const inCi = process.env['CI'] === 'true';

/**
 * The engines whose URL variable is set: `mariadb` from `YOURLS_TEST_MYSQL_URL`, `mysql` from
 * `YOURLS_TEST_MYSQL8_URL`. In CI a missing variable is an error.
 */
export function yourlsEngines(): YourlsEngineConfig[] {
  const engines: YourlsEngineConfig[] = [];
  for (const name of Object.keys(variables) as YourlsEngine[]) {
    const adminUrl = process.env[variables[name]];
    if (adminUrl) engines.push({ name, adminUrl });
    else if (inCi) throw new Error(`${variables[name]} must be set to run the importer tests`);
  }
  return engines;
}

/** Locally the importer tests skip without any engine; in CI a missing variable fails. */
export const skipWithoutMysql = !inCi && yourlsEngines().length === 0;

if (skipWithoutMysql) {
  console.warn(
    'SKIPPED importer tests: YOURLS_TEST_MYSQL_URL and YOURLS_TEST_MYSQL8_URL are not set (both are required in CI).',
  );
}

/**
 * `describe.each` over the configured engines. Without any engine (or with `skip`) it registers
 * one skipped placeholder, so that a file never fails for having no suite.
 */
export function describeEngines(
  name: string,
  suite: (engine: YourlsEngineConfig) => void,
  skip = false,
): void {
  const engines = yourlsEngines();
  if (skip || engines.length === 0) {
    describe.skip(name.replace('$name', 'without a source database'), () => {
      it('needs YOURLS_TEST_MYSQL_URL and YOURLS_TEST_MYSQL8_URL', () => undefined);
    });
    return;
  }
  describe.each(engines)(name, suite);
}

/** The three tables of YOURLS 1.10 as `functions-install.php` creates them. */
export function YOURLS_DDL(prefix: string): string[] {
  return [
    `CREATE TABLE \`${prefix}url\` (
      \`keyword\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
      \`url\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
      \`title\` text COLLATE utf8mb4_unicode_ci DEFAULT NULL,
      \`timestamp\` timestamp NOT NULL DEFAULT current_timestamp(),
      \`ip\` varchar(41) COLLATE utf8mb4_unicode_ci NOT NULL,
      \`clicks\` int(10) unsigned NOT NULL,
      PRIMARY KEY (\`keyword\`),
      KEY \`ip\` (\`ip\`),
      KEY \`timestamp\` (\`timestamp\`),
      KEY \`url_idx\` (\`url\`(30))
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
    `CREATE TABLE \`${prefix}options\` (
      \`option_id\` bigint(20) unsigned NOT NULL auto_increment,
      \`option_name\` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL default '',
      \`option_value\` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
      PRIMARY KEY (\`option_id\`,\`option_name\`),
      KEY \`option_name\` (\`option_name\`)
    ) AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE \`${prefix}log\` (
      \`click_id\` int(11) NOT NULL auto_increment,
      \`click_time\` datetime NOT NULL,
      \`shorturl\` varchar(100) BINARY NOT NULL,
      \`referrer\` varchar(200) NOT NULL,
      \`user_agent\` varchar(255) NOT NULL,
      \`ip_address\` varchar(41) NOT NULL,
      \`country_code\` char(2) NOT NULL,
      PRIMARY KEY (\`click_id\`),
      KEY \`shorturl\` (\`shorturl\`)
    ) AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ];
}

/**
 * The variant of an installation upgraded from before YOURLS 1.7: `log.shorturl` is a
 * `varchar(200)` in `utf8mb3` with a case-insensitive collation.
 */
export function YOURLS_DDL_UPGRADED(prefix: string): string[] {
  const [url, options, log] = YOURLS_DDL(prefix);
  return [
    url ?? '',
    options ?? '',
    (log ?? '').replace(
      '`shorturl` varchar(100) BINARY NOT NULL',
      '`shorturl` varchar(200) CHARACTER SET utf8mb3 COLLATE utf8mb3_general_ci NOT NULL',
    ),
  ];
}

export interface FixtureLink {
  keyword: string;
  url: string;
  title?: string | null;
  /** `YYYY-MM-DD HH:MM:SS`, written through the server's own time zone. */
  timestamp?: string;
  clicks?: number;
}

export interface FixtureClick {
  shorturl: string;
  clickTime: string;
  referrer?: string;
  userAgent?: string;
  ipAddress?: string;
  countryCode?: string;
}

export interface YourlsFixtureOptions {
  prefix?: string;
  links?: readonly FixtureLink[];
  clicks?: readonly FixtureClick[];
  /** `current` (default) or the `upgraded` variant of the log table. */
  ddl?: 'current' | 'upgraded';
  /** A column dropped after the tables are created, to show that the importer names it. */
  omitColumn?: { table: 'url' | 'log'; column: string };
  /** Changes the keyword column to a case-insensitive collation. */
  caseInsensitiveKeyword?: boolean;
  /** Widens the keyword column to this many characters (YOURLS makes it 100). */
  keywordLength?: number;
}

export interface YourlsFixture {
  /** The reader's URL: no password in it. */
  url: string;
  user: string;
  database: string;
  host: string;
  port: number;
  /** The reader's password, for `YOURLS_MYSQL_PASSWORD`. */
  password: string;
  prefix: string;
  /** An administrator connection to the same server, for tests that need one. */
  admin: Connection;
  drop(): Promise<void>;
}

const chunk = 400;

async function insertRows(
  admin: Connection,
  table: string,
  columns: string[],
  rows: unknown[][],
): Promise<void> {
  for (let start = 0; start < rows.length; start += chunk) {
    await admin.query(
      `INSERT INTO \`${table}\` (${columns.map((c) => `\`${c}\``).join(', ')}) VALUES ?`,
      [rows.slice(start, start + chunk)],
    );
  }
}

/**
 * Creates a database `yourls_t_<random>` with the YOURLS tables and a user `ro_<random>` that may
 * `SELECT` from `url` and `log` only, then inserts the rows in a session with `sql_mode = ''`
 * (MySQL 8.4's strict mode refuses the zero dates the fixtures need).
 */
export async function createYourlsFixture(
  engine: YourlsEngineConfig,
  options: YourlsFixtureOptions = {},
): Promise<YourlsFixture> {
  const prefix = options.prefix ?? 'yourls_';
  const suffix = randomBytes(6).toString('hex');
  const database = `yourls_t_${suffix}`;
  const user = `ro_${suffix}`;
  const password = randomBytes(16).toString('hex');
  const admin = await createConnection({
    uri: engine.adminUrl,
    multipleStatements: false,
    allowPublicKeyRetrieval: true,
  });
  const server = new URL(engine.adminUrl);
  try {
    await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    await admin.query(`USE \`${database}\``);
    await admin.query("SET SESSION sql_mode = ''");
    const statements =
      options.ddl === 'upgraded' ? YOURLS_DDL_UPGRADED(prefix) : YOURLS_DDL(prefix);
    for (const statement of statements) await admin.query(statement);
    if (options.omitColumn !== undefined) {
      const { table, column } = options.omitColumn;
      await admin.query(`ALTER TABLE \`${prefix}${table}\` DROP COLUMN \`${column}\``);
    }
    if (options.caseInsensitiveKeyword === true) {
      await admin.query(
        `ALTER TABLE \`${prefix}url\` MODIFY \`keyword\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT ''`,
      );
    }
    if (options.keywordLength !== undefined) {
      await admin.query(
        `ALTER TABLE \`${prefix}url\` MODIFY \`keyword\` varchar(${options.keywordLength}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT ''`,
      );
    }
    const links = options.links ?? [];
    if (options.omitColumn === undefined && links.length > 0) {
      await insertRows(
        admin,
        `${prefix}url`,
        ['keyword', 'url', 'title', 'timestamp', 'ip', 'clicks'],
        links.map((link) => [
          link.keyword,
          link.url,
          link.title === undefined ? null : link.title,
          link.timestamp ?? '2026-01-01 12:00:00',
          '203.0.113.9',
          link.clicks ?? 0,
        ]),
      );
    }
    const clicks = options.clicks ?? [];
    if (clicks.length > 0) {
      await insertRows(
        admin,
        `${prefix}log`,
        ['click_time', 'shorturl', 'referrer', 'user_agent', 'ip_address', 'country_code'],
        clicks.map((click) => [
          click.clickTime,
          click.shorturl,
          click.referrer ?? '',
          click.userAgent ?? '',
          click.ipAddress ?? '',
          click.countryCode ?? '',
        ]),
      );
    }
    await admin.query('CREATE USER ?@? IDENTIFIED BY ?', [user, '%', password]);
    for (const table of ['url', 'log']) {
      await admin.query(`GRANT SELECT ON \`${database}\`.\`${prefix}${table}\` TO ?@?`, [
        user,
        '%',
      ]);
    }
  } catch (error) {
    await admin.query('DROP USER IF EXISTS ?@?', [user, '%']).catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined);
    await admin.end().catch(() => undefined);
    throw error;
  }
  const port = Number(server.port === '' ? '3306' : server.port);
  const host = server.hostname;
  return {
    url: `mysql://${user}@${host}:${port}/${database}`,
    user,
    database,
    host,
    port,
    password,
    prefix,
    admin,
    drop: async () => {
      await admin.query('DROP USER IF EXISTS ?@?', [user, '%']).catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined);
      await admin.end().catch(() => undefined);
    },
  };
}

const longTail = (length: number): string => 'x'.repeat(length);

/** The clock, retention and time zone `STANDARD_FIXTURE` is written for. */
export const STANDARD_CLOCK = new Date('2026-12-17T12:00:00Z');
/** With retention 180, clicks at or after this instant are events. */
export const STANDARD_CUTOFF = '2026-06-20 12:00:00';

/** The user agents, addresses and referrers of the fixture clicks, for the privacy scan. */
export const FIXTURE_CLICK_VALUES = {
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  safari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  crawler: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  /** In the fixture country file: GB. */
  gb: '81.2.69.10',
  /** In the fixture country file: JP. */
  jp: '2001:218::1',
  /** Outside the fixture country file. */
  unknown: '198.51.100.23',
  newsReferrer: 'https://news.example.test/a?b=1',
  privateReferrer: 'http://192.168.1.1/',
  /** A referrer YOURLS cut at 200 characters, which no longer parses. */
  cutReferrer: `https://[${'2001:db8:'.repeat(30)}`.slice(0, 200),
} as const;

const v = FIXTURE_CLICK_VALUES;

/**
 * One row for every case of the link and click import. Written for `PUBLIC_URL`
 * `https://sho.rt`, `CLICK_RETENTION_DAYS` 180 and the clock `STANDARD_CLOCK`; the Shortforge link
 * `taken` of another user must exist before the run.
 */
export const STANDARD_FIXTURE: { links: FixtureLink[]; clicks: FixtureClick[] } = {
  links: [
    // The counter is above the logged rows.
    { keyword: 'abc', url: 'https://example.test/lower', title: 'Lower', clicks: 10 },
    // The log holds more rows than the counter says: the total is raised.
    { keyword: 'ABC', url: 'https://example.test/upper', title: 'Upper', clicks: 3 },
    // A counter without any log row: the clicks are in the link total only.
    { keyword: 'hello-world', url: 'https://example.test/hello', clicks: 5 },
    {
      keyword: '4f',
      url: 'https://example.test/sequential',
      timestamp: '2020-02-29 23:59:59',
      clicks: 4,
    },
    { keyword: 'frag1', url: 'https://example.test/p#a' },
    { keyword: 'frag2', url: 'https://example.test/p#b' },
    { keyword: 'dup1', url: 'https://example.test/same', timestamp: '2024-05-05 05:05:05' },
    { keyword: 'dup2', url: 'https://example.test/same', timestamp: '2024-06-06 06:06:06' },
    { keyword: 'ftp1', url: 'ftp://example.test/f', clicks: 2 },
    { keyword: 'mail', url: 'mailto:a@example.test' },
    { keyword: 'inv', url: 'http:///x' },
    { keyword: 'long', url: `https://example.test/${longTail(2100)}` },
    {
      keyword: 'padded',
      url: `   https://example.test/${longTail(2046 - 'https://example.test/'.length)}`,
    },
    { keyword: 'loop', url: 'https://sho.rt/x' },
    { keyword: 'admin', url: 'https://example.test/admin', clicks: 1 },
    { keyword: 'bad.kw', url: 'https://example.test/badkw' },
    {
      keyword: 'taken',
      url: 'https://example.test/wanted-taken',
      timestamp: '2023-03-03 03:03:03',
    },
    { keyword: 'notitle', url: 'https://example.test/notitle', title: '' },
    {
      keyword: 'bigtitle',
      url: 'https://example.test/bigtitle',
      title: `<b>${longTail(4990)}</b>`,
    },
    { keyword: 'zero', url: 'https://example.test/zero', timestamp: '0000-00-00 00:00:00' },
  ],
  clicks: [
    // abc, before the cut-off: around midnight in Europe/Berlin (UTC+1 in winter).
    { shorturl: 'abc', clickTime: '2026-01-01 10:00:00' },
    { shorturl: 'abc', clickTime: '2026-01-01 22:59:59' },
    { shorturl: 'abc', clickTime: '2026-01-01 23:00:00' },
    // abc, after the cut-off: events.
    {
      shorturl: 'abc',
      clickTime: '2026-12-01 10:00:00',
      userAgent: v.firefox,
      ipAddress: v.gb,
      countryCode: 'DE',
      referrer: v.newsReferrer,
    },
    {
      shorturl: 'abc',
      clickTime: '2026-12-01 10:00:01',
      userAgent: v.safari,
      ipAddress: v.jp,
      countryCode: '',
      referrer: 'direct',
    },
    {
      shorturl: 'abc',
      clickTime: '2026-12-01 10:00:02',
      userAgent: v.crawler,
      ipAddress: v.unknown,
      countryCode: 'eu',
      referrer: '',
    },
    {
      shorturl: 'abc',
      clickTime: '2026-12-01 10:00:03',
      userAgent: v.firefox,
      ipAddress: v.gb,
      countryCode: 'XX',
      referrer: v.privateReferrer,
    },
    // A zero click time is no click.
    { shorturl: 'abc', clickTime: '0000-00-00 00:00:00' },
    // ABC: one second before and exactly at the cut-off, and later events.
    { shorturl: 'ABC', clickTime: '2026-01-02 10:00:00' },
    { shorturl: 'ABC', clickTime: '2026-06-20 11:59:59' },
    {
      shorturl: 'ABC',
      clickTime: STANDARD_CUTOFF,
      userAgent: v.safari,
      ipAddress: v.gb,
      countryCode: 'ß',
    },
    {
      shorturl: 'ABC',
      clickTime: '2026-12-02 10:00:00',
      userAgent: v.firefox,
      ipAddress: v.unknown,
      countryCode: 'de',
      referrer: v.cutReferrer,
    },
    { shorturl: 'ABC', clickTime: '2026-12-02 10:00:01', referrer: 'DIRECT' },
    // 4f, before the cut-off: around midnight in UTC and America/New_York (UTC-5 in winter).
    { shorturl: '4f', clickTime: '2026-01-05 04:59:59' },
    { shorturl: '4f', clickTime: '2026-01-05 05:00:00' },
    { shorturl: '4f', clickTime: '2026-01-05 23:59:59' },
    { shorturl: '4f', clickTime: '2026-01-06 00:00:00' },
    // Clicks of links that are skipped (ftp1 always, admin unless renamed).
    { shorturl: 'ftp1', clickTime: '2026-12-01 11:00:00', ipAddress: v.gb },
    {
      shorturl: 'admin',
      clickTime: '2026-12-03 10:00:00',
      userAgent: v.firefox,
      ipAddress: v.gb,
      countryCode: 'FR',
    },
    // Orphans: no link has exactly this keyword.
    { shorturl: 'xyz', clickTime: '2026-01-03 10:00:00', ipAddress: v.jp },
    { shorturl: 'Abc', clickTime: '2026-01-03 10:00:01' },
    { shorturl: 'abc ', clickTime: '2026-01-03 10:00:02' },
  ],
};
