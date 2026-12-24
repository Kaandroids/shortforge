// The YOURLS tables, the row types of a YOURLS database and a generator of large, deterministic
// YOURLS data with the report numbers an import of it must give. Nothing here imports Vitest or a
// database driver, so the release check (scripts/release-check.ts) can use it outside the tests.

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

export interface YourlsDataSizes {
  links: number;
  clicks: number;
  /** The clicks and the links' creation times spread over this many days before `now`. */
  days: number;
}

export interface YourlsDataOptions {
  /** The clock the data is written for; the import must start within 12 hours after it. */
  now?: Date;
  /** The `CLICK_RETENTION_DAYS` of the importing installation (default 180). */
  retentionDays?: number;
}

/** The numbers of the import report for the generated data, as `formatReport` prints them. */
export interface ExpectedImportReport {
  linksRead: number;
  linksImported: number;
  linksRenamed: number;
  linksSkipped: number;
  /** Skipped links per reason; only reasons with at least one link. */
  skipped: Record<string, number>;
  clicksEvents: number;
  clicksDaily: number;
  clicksTotalsOnly: number;
  clicksSkippedLinks: number;
  clicksOrphan: number;
  /** Links whose logged clicks exceed the YOURLS counter. */
  totalsRaised: number;
}

export interface GeneratedYourlsData {
  links: FixtureLink[];
  clicks: FixtureClick[];
  /** The keywords of the links the import creates, in the order of `links`. */
  keywords: string[];
  expected: ExpectedImportReport;
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers on every machine. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const DAY_MS = 86_400_000;
/** No click lies this close to the retention cut-off, so a later start of the import changes nothing. */
const CUTOFF_MARGIN_MS = 12 * 3_600_000;
/** Every this many links one has an `ftp:` URL, which the import skips as `url_scheme`. */
const SKIP_EVERY = 500;
/** One click in this many is an orphan: its keyword has no link. */
const ORPHAN_EVERY = 1000;

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
];
const REFERRERS = ['direct', 'https://news.example.test/a', 'https://social.example.test/', ''];
const COUNTRIES = ['DE', 'US', 'FR', ''];

/** `YYYY-MM-DD HH:MM:SS` in UTC, the form the importer reads as UTC. */
function yourlsTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Deterministic YOURLS data of the given size for `seed`, with the numbers its import must report
 * at `now` with `retentionDays`: links with unique keywords and URLs (one in 500 with an `ftp:` URL,
 * skipped), counters above, equal to and below the logged clicks, clicks spread over `days` days
 * (none within 12 hours of the retention cut-off) and one orphan click in 1,000.
 */
export function generateYourlsData(
  seed: number,
  sizes: YourlsDataSizes,
  options: YourlsDataOptions = {},
): GeneratedYourlsData {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? 180;
  const cutoff = retentionDays === 0 ? undefined : now.getTime() - retentionDays * DAY_MS;

  const keywordOf = (index: number): string => `s${seed}k${index.toString(36)}`;
  const skippedLink = (index: number): boolean => index % SKIP_EVERY === SKIP_EVERY - 1;

  // The clicks first: who gets them decides the counters.
  const clicks: FixtureClick[] = [];
  const rows = new Array<number>(sizes.links).fill(0);
  const events = new Array<number>(sizes.links).fill(0);
  let orphans = 0;
  for (let index = 0; index < sizes.clicks; index += 1) {
    let time: number;
    do {
      time = now.getTime() - Math.floor(next() * sizes.days * DAY_MS) - 1000;
    } while (cutoff !== undefined && Math.abs(time - cutoff) < CUTOFF_MARGIN_MS);
    const orphan = sizes.links === 0 || index % ORPHAN_EVERY === ORPHAN_EVERY - 1;
    const link = orphan ? -1 : Math.floor(next() * sizes.links);
    clicks.push({
      shorturl: orphan ? `orphan${seed}x${index.toString(36)}` : keywordOf(link),
      clickTime: yourlsTime(new Date(time)),
      referrer: pick(REFERRERS),
      userAgent: pick(USER_AGENTS),
      ipAddress: `198.51.100.${Math.floor(next() * 254) + 1}`,
      countryCode: pick(COUNTRIES),
    });
    if (orphan) {
      orphans += 1;
      continue;
    }
    rows[link] = (rows[link] ?? 0) + 1;
    if (cutoff === undefined || time >= cutoff) events[link] = (events[link] ?? 0) + 1;
  }

  const links: FixtureLink[] = [];
  const keywords: string[] = [];
  const expected: ExpectedImportReport = {
    linksRead: sizes.links,
    linksImported: 0,
    linksRenamed: 0,
    linksSkipped: 0,
    skipped: {},
    clicksEvents: 0,
    clicksDaily: 0,
    clicksTotalsOnly: 0,
    clicksSkippedLinks: 0,
    clicksOrphan: orphans,
    totalsRaised: 0,
  };
  for (let index = 0; index < sizes.links; index += 1) {
    const logged = rows[index] ?? 0;
    // A tenth of the links counted more than they logged, a tenth fewer, the rest exactly that.
    const kind = index % 10;
    const counter = kind === 0 ? logged + 7 : kind === 1 ? Math.max(0, logged - 1) : logged;
    const keyword = keywordOf(index);
    const created = now.getTime() - Math.floor(next() * sizes.days * DAY_MS) - DAY_MS;
    const skipped = skippedLink(index);
    links.push({
      keyword,
      url: `${skipped ? 'ftp' : 'https'}://example.com/s${seed}/${index}?ref=${Math.floor(next() * 1e6)}`,
      title: index % 3 === 0 ? null : `Generated link ${index}`,
      timestamp: yourlsTime(new Date(created)),
      clicks: counter,
    });
    if (skipped) {
      expected.linksSkipped += 1;
      expected.skipped['url_scheme'] = (expected.skipped['url_scheme'] ?? 0) + 1;
      expected.clicksSkippedLinks += counter;
      continue;
    }
    keywords.push(keyword);
    expected.linksImported += 1;
    expected.clicksEvents += events[index] ?? 0;
    expected.clicksDaily += logged - (events[index] ?? 0);
    expected.clicksTotalsOnly += Math.max(0, counter - logged);
    if (logged > counter) expected.totalsRaised += 1;
  }
  return { links, clicks, keywords, expected };
}
