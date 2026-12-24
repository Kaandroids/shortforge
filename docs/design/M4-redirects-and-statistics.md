---
milestone: M4
status: accepted
date: 2026-12-17
---
# Redirects and statistics: technical design

## Scope

M4 makes short links work: a visitor's request for `/{keyword}` is answered with a redirect, the click is recorded without storing any address, and signed-in users and the public see the figures ([ADR 0019](../adr/0019-build-order.md)). It also adds the daily tasks that expire click details and expired sessions. It builds on [M1-foundation.md](M1-foundation.md), [M2-accounts-and-setup.md](M2-accounts-and-setup.md) and [M3-links.md](M3-links.md) and uses their interfaces unchanged unless this document says otherwise: the route rules and `registerFeature`, the `auth` and `limit` route options, `PUBLIC_ROUTES` (which already lists `GET /public/stats/:keyword`), the public limit of 120 calls per minute per address, the Problem helpers and `prefixFields`, `audit()`, the migration runner, the request log and its serializers, `normaliseAddress`, the error pages, the startup steps, the screen registry, the API client, the string catalogue and its lint rule, `expectContract`, the authentication matrix, the e2e users and address ranges, and from M3 `findByKeyword`, `getLinkById`, `incrementClickCount`, `getLinkTotals`, `resolvePrefixShorten`, `shortUrlFor`, `dayStart`, the statistics slot `src/web/links/panels.tsx`, `ShareBox` and `OutboundLink`.

It covers twelve issues. They are numbered here in dependency order, and the rest of the document refers to them as "issue 1" to "issue 12":

1. **#22 Click data model, deriveClickFields and recordClick.**
2. **#28 Redirect route with click recording.**
3. **#49 Bundled DB-IP country database in the image.**
4. **#23 Retention task runRetention and recordHistoricalDays.**
5. **#24 In-process scheduler with retention and session purge.**
6. **#56 Root, fixed answers and reserved paths.**
7. **#57 404 page and 503 page.**
8. **#50 Figure queries and the admin endpoints for one link and for all links.**
9. **#51 Public statistics endpoint.**
10. **#58 Public statistics route and prefix shortening.**
11. **#52 Public statistics page with chart components.**
12. **#53 Admin statistics panel in the link detail page.**

**Out of scope** (later milestones):
- the browser, operating system and device breakdown and its Technology tab, and the "Include short URLs with the same long URL" option (M6). The three fields are recorded from issue 1, so nothing is backfilled; the answers and screens of M4 do not show them, and `includeSameUrl` is not a parameter yet (an unknown query parameter is a 400 on `/api/v1`, as for every route);
- the importer, the only caller of `recordClick` with `tx` and `occurredAt` and of `recordHistoricalDays` (M5); M4 builds and tests those options;
- the latency check on the reference machine size and the README sections "Privacy and GDPR" and "Moving from YOURLS" (M5). M4 delivers the latency script, runs it in CI, and writes the facts that section will hold;
- QR codes on the link detail page and the API reference page (M6).

**Screens.** M4 adds or changes five screens, each with a mockup in [`M4-screens/`](M4-screens/): the public statistics page, the statistics panel of the link detail page, the 404 page, the 503 page and the About screen's geolocation section (see "Screens" under Interfaces). The shell, Login, Setup, Users, Account, the link list, the dialogs, quick shorten and Tools are unchanged.

### Duties taken over from M3

M3 recorded these requirements for M4; this design meets them in the places named:
- **ASCII `Location`.** The redirect sends `new URL(link.url).href`, never the stored text (see "Redirect answers"); the e2e flow checks a path with `€` and a CJK host.
- **Prefix shortening is never logged raw.** The handler passes `request.url` to `resolvePrefixShorten` and logs nothing of it; the request log holds `route: null` for every public path (see "Logs").
- **Punycode next to Unicode.** The public statistics page shows "Shown in browsers as xn--…" under a Unicode host, with the helper of the M3 detail page.
- **The statistics panel** registers in `src/web/links/panels.tsx`; the detail page is not edited.
- **The counters flow** of `links-counters.spec.ts` gains the drop in clicks after a delete (issue 2).
- **The "Shorten by typing" card** of the Tools page works once issue 10 is merged.

### Requirements recorded for M5 and M6

- **Importer (M5).** It calls `stats.deriveClickFields` with the YOURLS address and user agent of each click inside the retention period and `stats.recordClick(linkId, fields, { occurredAt, tx })`, and `stats.recordHistoricalDays(linkId, days, { tx })` for older clicks, on the object that `createStats` returns. It never writes the stats tables itself.
- **Release checks (M5).** `scripts/latency.ts` runs against the image on the reference machine size with the 50 ms target at the server.
- **Operator commands (M5).** `migrate`, `user:reset-password` and `import-yourls` run startup steps 1 to 3 only and never create the scheduler; their tests assert it.
- **README (M5).** The "Privacy and GDPR" section repeats the click facts of "Operator documentation touched in M4".
- **Technology and aggregate (M6).** `browsers`, `operatingSystems`, `devices` and `includeSameUrl` extend `LinkStats` only; `PublicLinkStats` keeps its field list.

### Revisions after review

The code and security reviews of this design changed: browser and OS names from a fixed list; IP-literal referrers counted as direct; a gate of 2 statistics reads with a 60-second cache of public answers; a server-side `statement_timeout` of 5 s on every pool connection; a cap of 10 recorded clicks per minute per address and link; a 2-second drain and the parallel stop of the scheduler on shutdown; the order of checks on the public route; malformed percent-encodings and every other public 404 answered with the one 404 page; the exact Dockerfile `country` stage; the Caddy log rule for prefix paths; a separate `latency` Playwright project; more tests. [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md) now supersedes ADR 0007 and records the gate, the cap and the timeout.

### Amendments after M4

- **A waiting list for keyword lookups (M5 release check).** The release check measured 4 of 3,000 latency-phase redirects and 79 of 30,000 load-phase redirects answered `503` at a steady 50 and 100 a second: with no waiting at all, a burst of five lookups within a millisecond or two refused the fifth. The cap of 4 lookups at once stays, and so does the pool budget; a lookup that finds the 4 places taken now waits for one in a bounded first-in-first-out list of 64 (`MAX_QUEUED_LOOKUPS`, seam `maxQueuedLookups`). A freed place passes straight to the first waiter, so a newcomer never overtakes the list. The 3-second limit covers the time in the list and the lookup together. The `503` page is answered at once when 64 lookups already wait, and at the 3-second limit otherwise; both count in the `redirect.lookupSlow` line, and a refusal of a full list also in its own `redirect.lookupRefused` line. A visitor whose connection closes while waiting leaves the list at once, runs no query and is not counted; the handler follows the request's own `signal` (one listener per request, so pipelined requests on one connection add none to the socket). A place handed to a waiter that has just given up (its limit or its disconnect came first) passes on to the next waiter. The statistics read gate is not reused: it has the public share, a 1-second wait limit and its own `Retry-After`, and it frees a place when its work returns, whereas a lookup holds its place until its query ends. Recorded in [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md).

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and the M1 to M3 import rules. Two modules are new: `stats` (owns the click tables and everything shown about clicks) and `redirect` (owns no table; answers every public path). New and changed files only:

```
drizzle/
  0004_click_stats.sql              issue 1: click_events, click_daily
scripts/
  country-db.json                   issue 3: the pinned month, URL, SHA-256 and probe address of the DB-IP file
  fetch-country-db.ts               issue 3: download, checksum, gunzip, probe; run by the Dockerfile
  third-party.ts                    issue 3: appends the DB-IP entry read from country-db.json
  latency.ts                        issue 2: measureLatency() and its command line
Dockerfile                          issue 3: the `country` stage; the runtime copies dist/country.mmdb
Caddyfile                           issue 10: the log filter also empties prefix-shortening URIs
.github/workflows/ci.yml            issue 3: checks the country file of the built image
package.json                        issue 1: bowser, isbot, maxmind; issue 11: @mantine/charts, recharts
playwright.config.ts                issue 2: the `latency` project, which depends on links-serial
eslint.config.js                    issue 1: statsModule and redirectModule patterns, the schema exception,
                                    the library rule; issue 2: redirect may import stats
README.md                           issues 2, 3, 4, 6, 10 (see "Operator documentation touched in M4")
src/server/
  compose.ts                        issue 1: createStats; issue 2: createRedirect; issue 5: createTasks
  app.ts                            issue 2: AppOptions.redirect; issue 6: registerRootRedirect removed
  cli.ts                            issue 5: passes createTasks to serve
  stats/                            new module
    index.ts                        public exports (below)
    schema.ts                       issue 1: Drizzle tables; the only stats file that imports ../links/schema.js
    fields.ts                       issue 1: createFieldDeriver (the only file that imports bowser and isbot)
    country-db.ts                   issue 1: openCountryDb, CountryLookup (the only file that imports maxmind);
                                    issue 3: the default file path
    country-file.ts                 issue 3: verifyCountryFile (checksum, gunzip, probe), used by the fetch script
    record.ts                       issue 1: recordClick; issue 4: recordHistoricalDays
    retention.ts                    issue 4: runRetention
    query.ts                        issue 8: parseStatsQuery
    series.ts                       issue 8: buildSeries, bestDay, averages (pure)
    figures.ts                      issue 8: the figure SQL, getLinkStats, getOverallStats; issue 9: getPublicLinkStats
    routes/admin.ts                 issue 8: GET /links/:id/stats, GET /stats
    routes/public.ts                issue 9: GET /public/stats/:keyword
    feature.ts                      issue 1: createStats, the ApiFeature (routes from issues 8 and 9)
  redirect/                         new module; owns no table
    index.ts                        public exports (below)
    classify.ts                     issue 2: keyword; issue 10: `+` form and prefix form
    handler.ts                      issue 2: handlePublicPath, the lookup time limit, the pending clicks
    click-writer.ts                 issue 2: createClickWriter (ADR 0028)
    fixed.ts                        issue 6: GET /, /robots.txt, /favicon.ico
    pages.ts                        issue 2: a bare 404 page; issue 7: the designed 404 and 503 pages
    feature.ts                      issue 2: createRedirect
  links/
    admin-static.ts                 issue 6: registerRootRedirect removed, appFiles added
    days.ts                         issue 1: moved to src/shared/days.ts
    index.ts                        issue 6: exports appFiles instead of registerRootRedirect
  operations/
    scheduler.ts                    issue 5: createScheduler
    startup.ts                      issue 5: the scheduler step, ServeOptions.tasks, stop on shutdown
    database.ts                     issue 2: statement_timeout of 5 s on every pool connection
    migrations.ts                   issue 2: SET LOCAL statement_timeout = 0 in the migration transaction
    http/errors.ts                  issue 2: publicPaths in the not-found handler; issue 7: ErrorPages,
                                    no-store on every HTML error page
    http/register.ts                issues 2 and 7: passes publicPaths and pages through
    http/security-headers.ts        issue 10: frame-ancestors 'none' on every response
    index.ts                        issue 5: createScheduler and its types; issue 7: ErrorPages
  test/
    stats.ts                        issue 1: statsApp, clickFrom, the fixture country file
    mmdb.ts                         issue 1: writeCountryFixture, a minimal MMDB writer for tests
src/shared/
  days.ts                           issue 1: dayStart (moved), dayOf, addDays, hourStart
  stats.ts                          issue 1: click field rules; issues 8 and 9: query and answer schemas
  countries.ts                      issue 8: countryName, flagEmoji
  strings.ts                        new keys: stats.*, redirect.*, scheduler.*, page.linkNotFound.*,
                                    page.unavailable.*, web.stats.*, web.about.geo*
src/web/
  index.html                        issue 6: favicon link; issue 10: the noscript notice
  public/favicon.ico                issue 6: the product icon
  main.tsx                          issue 10: chooses the admin root or the public statistics root
  app/AdminRoot.tsx                 issue 10: the former body of main.tsx, unchanged
  stats/
    PublicStatsRoot.tsx             issue 10: a placeholder; issue 11: the page
    PublicStatsPage.tsx             issue 11
    LinkStatsPanel.tsx              issue 12
    TrafficTab.tsx, LocationsTab.tsx, ShareTab.tsx, SourcesTab.tsx, SummaryList.tsx   issues 11, 12
    charts/ClicksChart.tsx, BreakdownChart.tsx, FigureTable.tsx                      issue 11
    ranges.ts                       issue 11: presets, bounds, auto-selection (pure)
    statsState.ts                   issue 11: URL and fragment to state and back (pure)
  links/panels.tsx                  issue 12: one entry
  operations/AboutPage.tsx          issue 3: the geolocation section
  api/queries.ts                    issues 11, 12: usePublicStats, useLinkStats, queryKeys
e2e/
  auth.setup.ts                     issue 2: users and keys for the redirect, stats-public and stats-admin specs
  redirect.spec.ts                  issues 2, 6, 7, 10
  public-stats.spec.ts              issue 11
  link-stats.spec.ts                issue 12
  links-counters.spec.ts            issue 2: clicks drop after a delete; issue 8: GET /stats totals
  latency.spec.ts                   issue 2; runs in the links-serial project
```

**stats** owns `click_events` and `click_daily`, the reduction of a click to its coarse fields, the click transaction, the historical days of the importer, the retention task, every figure query, the three statistics endpoints, the public statistics page and the admin statistics panel ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)). Functions that need the configuration, the country database or a clock are bound once by `createStats`, which `compose.ts` calls, so that the importer in M5 receives the same bound object. `runRetention` takes the `Db` and its options, because the scheduler calls it outside the app.

**redirect** answers every `GET` and `HEAD` that is not a route of another module and not under `/admin` or `/api/` ([ADR 0007](../adr/0007-redirect-and-click-recording.md)): short links, `+` pages, prefix shortening, the root, `robots.txt`, `favicon.ico`, and the 404 and 503 pages, which operations uses for every HTML 404 and 503. It owns the click writer of [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md). It reads links through `findByKeyword` and writes only through `stats.recordClick`.

**links** loses `registerRootRedirect` (M3 decision 23 said M4 takes `/`), gains `appFiles` (send `index.html` or `favicon.ico` of the built app with a chosen `Cache-Control`), and imports `dayStart` from `src/shared/days.ts`.

**operations** gains the scheduler and the scheduler step, a `publicPaths` responder and `ErrorPages` in its not-found and error handlers, and `frame-ancestors 'none'` on every response.

**api** is unchanged: `GET /public/stats/:keyword` has been in `PUBLIC_ROUTES` since M1, and every route with `auth: 'none'` already counts against the public limit.

### New public exports

| Module | `index.ts` adds |
|---|---|
| `stats` (new) | `createStats`, `Stats`, `StatsDeps`, `ClickFields`, `Device`, `RecordClickOptions`, `HistoricalDay`, `CountryLookup`, `openCountryDb`, `runRetention`, `RetentionOptions` |
| `redirect` (new) | `createRedirect`, `Redirect`, `RedirectDeps`, `ClickJob` |
| `links` | `appFiles`, `AppFiles`; `registerRootRedirect` removed |
| `operations` | `createScheduler`, `Scheduler`, `ScheduledTask`, `ErrorPages`; `ServeOptions.tasks`, `OperationsHttpOptions.publicPaths` and `.pages` |
| `src/shared` | `stats.ts`, `countries.ts`, `days.ts` |

### Import rules

The M3 table holds, with these additions:

| File | May import | Never imports |
|---|---|---|
| `src/server/stats/**` | `src/shared`, its own files, `../operations/index.js`, `../api/index.js`, `../links/index.js`, `drizzle-orm`, `fastify`, `bowser` and `isbot` (only `fields.ts`), `maxmind` (only `country-db.ts` and `country-file.ts`), `node:*` | deep paths of other modules (except below), `redirect`, `accounts`, `app.ts`, `cli.ts`, `src/server/test` |
| `src/server/stats/schema.ts` | also `../links/schema.js`, and nothing of the application but schema files | — |
| `src/server/redirect/**` | `src/shared`, its own files, `../operations/index.js`, `../links/index.js`, `../stats/index.js` (types only), `../api/index.js` (only `createAttemptLimit`, for the click cap), `fastify`, `node:*` | deep paths, `accounts`, `app.ts`, `cli.ts`, `src/server/test` |
| `src/server/accounts/**`, `operations/**`, `api/**`, `links/**` | as in M3 | `stats`, `redirect` (no cycle) |
| `src/server/app.ts`, `compose.ts` | also `./stats/index.js`, `./redirect/index.js` | deep module paths |
| `scripts/fetch-country-db.ts` | `../src/server/stats/country-file.js` (as `third-party.ts` imports operations' file) | — |
| `src/server/stats/country-file.ts` | `node:*` and `maxmind` only, so the Docker `country` stage can run it with nothing else of the source | everything of the application |

ESLint changes (issue 1, the redirect row in issue 2):
- `statsModule` and `redirectModule` patterns join the `src/server/**` catch-all, so other modules reach them only through `index.js`; `accounts`, `operations`, `api` and `links` refuse `**/stats`, `**/stats/**`, `**/redirect` and `**/redirect/**`;
- one block for `src/server/stats/schema.ts` alone allows `../links/schema.js`;
- `bowser` and `isbot` are refused everywhere except `src/server/stats/fields.ts`, and `maxmind` everywhere except `src/server/stats/country-db.ts`, `src/server/stats/country-file.ts`, `src/server/test/**` and `scripts/**` ([ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md): replacing a library touches only the derivation);
- the lint fixture test gains: a deep import into `stats` from `redirect` fails; `links` importing `stats` fails; `stats/record.ts` importing `../links/schema.js` fails while `stats/schema.ts` passes; `redirect/handler.ts` importing `bowser` fails.

### Dependencies added in M4

| Package | Kind | Reason |
|---|---|---|
| `bowser` (MIT), exact version | runtime | Browser, operating system and device type from the user agent ([ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)), issue 1 |
| `isbot` (Unlicense), exact version (its pattern list changes between releases, so a bump is a reviewed change) | runtime | Marks crawlers as the device `bot`, issue 1 |
| `maxmind` (MIT) | runtime | Reads the bundled MMDB country file in memory, issue 1 |
| `@mantine/charts` (MIT), same version as `@mantine/core` | runtime | Line and donut charts ([ADR 0009](../adr/0009-admin-interface.md)), issue 11 |
| `recharts` (MIT), the version `@mantine/charts` names as its peer | runtime | The drawing library under Mantine Charts, issue 11 |

No load-testing package is added: `scripts/latency.ts` uses Node's `fetch` and measures the p95 itself (decision 19). No MMDB writer package is added: the test fixture is written by a small helper (decision 15). All packages appear in the third-party list automatically, through `pnpm licenses list`.

## Diagram

```mermaid
flowchart LR
    visitor([Visitor through Caddy])
    browser([Admin app: link detail with statistics panel])
    pubpage([Public statistics page at /abc+])
    script([Program with an API key])
    importer([importer, M5])
    nf[operations not-found handler: GET and HEAD outside /admin and /api/]
    fixed[redirect fixed routes: /, robots.txt, favicon.ico]
    handler[redirect handlePublicPath: classify, lookup within 3 s]
    writer[redirect click writer: 4 at once, 1,000 waiting]
    derive[stats deriveClickFields]
    record[stats recordClick: event, day, total in one transaction]
    figures[stats figure queries and routes]
    sched[operations scheduler]
    retention[stats runRetention]
    purge[accounts purgeExpiredSessions]
    links[links: findByKeyword, resolvePrefixShorten, getLinkById, getLinkTotals, incrementClickCount]
    geo[(country.mmdb in the image)]
    files[(admin app files)]
    pg[(PostgreSQL: links, click_events, click_daily)]
    target{{Long URL site}}
    log[(stdout: request lines, click.failed, click.dropped, retention.done)]
    visitor --> fixed
    visitor --> nf
    nf --> handler
    handler --> links
    handler -- 302 --> target
    handler -- /abc+ shell --> files
    handler -- after the response --> derive
    derive --> geo
    derive --> writer
    writer --> record
    record --> links
    record --> pg
    pubpage --> figures
    browser --> figures
    script --> figures
    figures --> links
    figures --> pg
    importer --> derive
    importer --> record
    sched --> retention
    sched --> purge
    retention --> pg
    writer --> log
    retention --> log
```

## Interfaces

### Composition (issues 1, 2, 5)

`compose.ts` builds stats and redirect next to accounts and links; no module builds another:

```ts
const links = createLinks({ db: database.db, config });
const stats = createStats({ db: database.db, config, log: logger });
const redirect = createRedirect({ db: database.db, config, clicks: stats, log: logger });
return buildApp({
  …,
  redirect,
  features: [accounts.feature, links.feature, stats.feature, siteFeature({ … })],
});

export function createTasks(deps: { config: Config; database: Database; logger: Logger }): ScheduledTask[];
```

`cli.ts` passes `tasks: createTasks` to `serve`. `buildApp` keeps working without `redirect` (tests of other modules): public paths then get the 404 page of operations and `/` is not a route.

```ts
// app.ts
export interface AppOptions { …; redirect?: Redirect }
// in buildApp, in this order:
registerOperationsHttp(app, { …, publicPaths: options.redirect?.handlePublicPath, pages: options.redirect?.pages });
if (options.setupRequired !== undefined) registerSetupRedirect(app, …);
options.redirect?.registerRoutes(app, { appFiles: serveAdmin ? appFiles : undefined });
if (serveAdmin) await registerAdminStatic(app, webRoot);
await registerApi(app, …);
```

### Stats module (issues 1, 3, 4, 8, 9)

```ts
export type Device = 'desktop' | 'mobile' | 'tablet' | 'bot' | 'other';
export interface ClickFields {
  country: string | null;        // ^[A-Z]{2}$
  referrerHost: string | null;   // lower case, 1 to 253 characters, no scheme, port, path or query
  browser: string | null;        // 1 to 64 code points
  os: string | null;             // 1 to 64 code points
  device: Device | null;
}
export interface RecordClickOptions { occurredAt?: Date; tx?: DbTransaction }
export interface HistoricalDay { day: string; count: number }   // YYYY-MM-DD in SITE_TIMEZONE; 1 to 2,147,483,647
export interface CountryLookup { country(address: string): string | null }   // never throws
export interface StatsDeps {
  db: Db;
  config: Config;                // publicUrl, siteTimezone, clickRetentionDays, publicStats
  log: Pick<Logger, 'warn' | 'error'>;
  /** Default: openCountryDb() on the file in the image. */
  countries?: CountryLookup;
  /** Test seam. Default: () => new Date(). */
  now?: () => Date;
}
export interface Stats {
  feature: ApiFeature;           // name 'stats'
  deriveClickFields(ip: string | undefined, userAgent: string | undefined, referrer: string | undefined): ClickFields;
  recordClick(linkId: number, fields: ClickFields, options?: RecordClickOptions): Promise<boolean>;
  recordHistoricalDays(linkId: number, days: readonly HistoricalDay[], options?: { tx?: DbTransaction }): Promise<boolean>;
  getLinkStats(linkId: number, query: StatsQuery): Promise<LinkStats | undefined>;
  getPublicLinkStats(keyword: string, query: StatsQuery): Promise<PublicLinkStats | undefined>;
  getOverallStats(query: StatsQuery): Promise<OverallStats>;
}
export function createStats(deps: StatsDeps): Stats;
export function openCountryDb(file?: URL, log?: Pick<Logger, 'warn' | 'error'>): CountryLookup;
export interface RetentionOptions { retentionDays: number; now?: Date; signal?: AbortSignal; log: Pick<Logger, 'info' | 'debug'> }
export function runRetention(db: Db, options: RetentionOptions): Promise<number>;   // the number of events deleted
```

Issue 1 creates `feature.ts` with a routes plugin that registers nothing yet and wires `createStats` into `compose.ts`, so that issues 8 and 9 each add one route file and one `register` line.

#### Click fields (`fields.ts`, issue 1)

`deriveClickFields` is synchronous and pure apart from the in-memory country lookup. It never throws: an unexpected error inside it gives all five fields `null`. Nothing it receives is stored, logged or kept after it returns.

| Field | Input | Rule |
|---|---|---|
| `country` | the client address, `request.ip` | `normaliseAddress` (operations) first, so an IPv4-mapped address is looked up as IPv4. `unknown` (missing, malformed, with a zone id) gives `null`. Otherwise `countries.country(address)`, kept only when it matches `^[A-Z]{2}$`; private, reserved and unlisted addresses are not in the file and give `null` |
| `referrerHost` | the `Referer` header | Missing or empty: `null`. The first 2,048 characters are parsed with `new URL`; a parse failure, a scheme other than `http:` or `https:`, an empty host, a host longer than 253 characters, an IP-literal host (IPv4 or bracketed IPv6, checked with `net.isIP` after removing brackets: it may be a visitor's own machine on a private network, so it is never stored), or a host equal to the host of `PUBLIC_URL` (both lower case, trailing dots removed, any port and scheme) give `null`, which counts as direct. Otherwise the parser's `hostname` (lower case, IDN in punycode, IPv6 in brackets) with trailing dots removed. Path, query, port and credentials are never looked at |
| `browser`, `os` | the `User-Agent` header | Missing or empty: `null`. The user agent is cut to its first 512 characters once, and that string is what both `Bowser.parse` and `isbot` see. A name that is in the fixed list `BROWSERS` or `OPERATING_SYSTEMS` of `src/shared/stats.ts` is kept; any other name, and no name, is `Other`. So no free text from a user agent (such as `Acme-Tracker-u12345`) is ever stored |
| `device` | the same | Missing or empty user agent: `null`. `isbot` on the 512-character string true: `bot`. Otherwise Bowser's platform type `desktop`, `mobile` or `tablet` as such, anything else (`tv`, none) `other` |

The fixed lists (exact strings as Bowser names them): `BROWSERS` = Chrome, Chromium, Firefox, Safari, Microsoft Edge, Opera, Samsung Internet for Android, Yandex Browser, UC Browser, Vivaldi, Internet Explorer, Android Browser, Electron, Other; `OPERATING_SYSTEMS` = Windows, macOS, iOS, Android, Linux, Chrome OS, Windows Phone, HarmonyOS, Other. Adding a name is a code change with a test; no migration is needed, because the table checks only the length. A header sent twice arrives as an array; the first value is used. Bots are counted like any click, with the device `bot`; nothing is filtered ([ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md), decision 9).

#### Country database (`country-db.ts`, issues 1 and 3)

- **The file** is `dist/country.mmdb` in the image (`/app/dist/country.mmdb`), next to `third-party.json`; `openCountryDb` resolves it as `new URL('../../country.mmdb', import.meta.url)` from `dist/server/stats/`. There is no environment variable for it: the configuration keeps its eleven names (decision 13).
- **Loading.** `createStats` calls `openCountryDb()` once: `readFileSync`, then `new Reader(buffer)` of `maxmind`. The whole file stays in memory (tens of megabytes of external memory, within the container's 512 MB). A missing file logs `stats.countryDbMissing` at `warn` once and gives a lookup that always answers `null`; an unreadable or invalid file logs `stats.countryDbInvalid` at `error` once and does the same. Clicks are recorded either way. In development and in tests there is no file unless a test passes `countries`.
- **Lookup.** `reader.get(address)?.country?.iso_code`, inside `try`; anything else is `null`.
- **The pin and the build** (issue 3). `scripts/country-db.json` is `{ "month": "2026-12", "url": "https://download.db-ip.com/free/dbip-country-lite-2026-12.mmdb.gz", "sha256": "<64 hex of the .gz>", "probe": { "address": "<an address>", "country": "<its code>" } }`, the probe chosen when the pin is set and checked against that file. The Dockerfile stage:

  ```dockerfile
  # The DB-IP country file of the pinned month, checked and probed. Only the pin, the script and
  # the checker are copied, so a source change does not download the file again.
  FROM deps AS country
  COPY scripts/country-db.json scripts/fetch-country-db.ts ./scripts/
  COPY src/server/stats/country-file.ts ./src/server/stats/
  RUN pnpm exec tsx scripts/fetch-country-db.ts scripts/country-db.json /tmp/country.mmdb
  ```

  and the runtime stage gains `COPY --from=country /tmp/country.mmdb ./dist/country.mmdb`. `country-file.ts` imports only `node:*` and `maxmind` (which `deps` has), so the stage needs nothing else. `verifyCountryFile(gz, pin)` checks the SHA-256 of the download, gunzips it with `zlib.gunzipSync(gz, { maxOutputLength: 268_435_456 })` (256 MB; a larger output fails), opens it with `maxmind`'s `Reader` and requires the probe to answer the pinned country. The script fetches with a 120-second timeout and a 32 MB cap on the download, and writes the file only after every check passed; any failure exits non-zero and fails the build.

#### `recordClick(linkId, fields, options)` (`record.ts`, issue 1)

1. `fields` is checked against `clickFieldsSchema` (`src/shared/stats.ts`: country format, host rules, `browser` and `os` from the fixed lists, `device` from its five values); a violation throws `new TypeError('click fields invalid: <field names>')` before any query. The message names the fields only, never a value, so a logged failure cannot carry one (the table constraints are the second line).
2. `occurredAt = options.occurredAt ?? now()`; `day = dayOf(occurredAt, config.siteTimezone)` (`YYYY-MM-DD`, computed in TypeScript, decision 11).
3. The work, on `tx`:
   - `incrementClickCount(tx, linkId)` (links). `false` means the link no longer exists (deleted after the lookup): nothing else is written and the answer is `false`;
   - `INSERT INTO click_events (link_id, occurred_at, country, referrer_host, browser, os, device) VALUES (…)`;
   - `INSERT INTO click_daily (link_id, day, count) VALUES ($1, $2, 1) ON CONFLICT (link_id, day) DO UPDATE SET count = click_daily.count + EXCLUDED.count`;
   - answer `true`.
4. Without `options.tx`, the work runs in `db.transaction(…)`; any failure rolls back all three writes and throws. With `options.tx`, the work runs directly on it: `recordClick` neither begins nor commits, and a failure throws and leaves the caller's transaction for the caller to roll back.

The links row is updated first, so two clicks on one link, and a click and a delete of that link, are serialised by its row lock; a delete that commits first makes the click answer `false`. There is no switch that turns recording off ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)).

#### `recordHistoricalDays(linkId, days, options)` (`record.ts`, issue 4)

1. Each entry is checked: `day` a real date `YYYY-MM-DD` from 1970 to 9999, `count` a whole number from 1 to 2,147,483,647; anything else throws a `TypeError`. Entries of the same day are added together first (a sum over the limit throws). A day whose stored count plus the new one exceeds 2,147,483,647 makes the upsert fail with PostgreSQL's integer overflow (`22003`), and the whole call rolls back; at the product's load that needs about two billion clicks on one link in one day. An empty list answers `true` without a query.
2. The work: `incrementClickCount(tx, linkId, sum)` once; `false` answers `false` with nothing written. Then the days are upserted with the same `ON CONFLICT … count + EXCLUDED.count`, at most 1,000 rows per statement. Imported days and live clicks of the same day add up.
3. One transaction of its own, or directly on `options.tx`, as for `recordClick`.

#### `runRetention(db, options)` (`retention.ts`, issue 4)

1. `retentionDays` 0: log `retention.off` at `debug`, answer 0, touch nothing.
2. `cutoff = now − retentionDays × 86,400,000 ms` (whole days of 24 hours; the events are instants).
3. Repeat until fewer than 10,000 rows are deleted, or `signal` is aborted between two statements:
   `DELETE FROM click_events WHERE id IN (SELECT id FROM click_events WHERE occurred_at < $cutoff LIMIT 10000)`.
   Each statement commits by itself, so no lock is held for long and a stop between batches loses nothing. An event therefore disappears at most 24 hours (plus the 60-second first delay after a restart) after it passes the retention period. PostgreSQL's autovacuum reclaims the space; the README says when an operator may run `VACUUM click_events` by hand.
4. Log `retention.done` at `info` with `{ deleted, retentionDays, durationMs }` and answer the number.

`click_daily` and `links.click_count` are never touched. A second run right after the first deletes nothing. An error propagates to the scheduler, which logs it; the next run starts over.

### Scheduler (`operations/scheduler.ts`, issue 5)

```ts
export type TaskRun = (signal: AbortSignal) => Promise<unknown>;
export interface ScheduledTask { name: string; everyMs: number; firstDelayMs: number; run: TaskRun }
export interface Scheduler {
  registerTask(name: string, everyMs: number, firstDelayMs: number, run: TaskRun): void;
  start(): void;
  stop(timeoutMs?: number): Promise<void>;   // default 2000; never throws
}
export interface SchedulerDeps {
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Test seam. Default: the global timers. */
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  now?: () => number;
}
export function createScheduler(deps: SchedulerDeps): Scheduler;

// startup.ts
export interface ServeOptions { …; tasks?: (deps: { config: Config; database: Database; logger: Logger }) => ScheduledTask[] }
```

- **Registration.** Names are unique; `everyMs` is at least 1,000 and `firstDelayMs` at least 0; a breach, or `registerTask` after `start`, throws.
- **Timers.** `start` arms one `setTimeout(firstDelayMs)` per task. Each run arms the next timer when it begins, `everyMs` later (start to start). Every timer is `unref()`'d, so the scheduler never keeps the process alive.
- **No overlap.** A timer that fires while the task's previous run is still going logs `scheduler.taskOverlap` at `warn` with `{ task }` and skips that run.
- **Failures.** A run that rejects or throws is logged at `error` as `scheduler.taskFailed` with `{ task, err }` (the M1 `err` serializer: class, code and stack, never a database message); the process and the other tasks go on. A run that succeeds logs `scheduler.taskDone` at `info` with `{ task, durationMs }`.
- **Stop.** `stop` clears every timer, aborts the signal passed to the running tasks and waits for them up to `timeoutMs`; a task that does not finish is abandoned (its connection is cut when the pool closes, and `runRetention` loses nothing because each batch commits alone).
- **The step.** Startup step 6, `scheduler`, creates the scheduler with the logger, registers `options.tasks?.(…)` and starts it. Only `serve` runs this step; the operator commands of M5 run steps 1 to 3 and never create a scheduler.
- **Shutdown**, after `listen` has started: on the signal, `app.close()` (which waits for the requests in flight, then, through redirect's `onClose` hook, drains the click writer for up to 2 s) and `scheduler.stop(2000)` start together; `serve` waits for both (`Promise.allSettled`), then closes the pool. Worst case: a request in flight is bounded by the 5-second `statement_timeout`, then the drain takes 2 s, so about 7 s, within M1's 8-second exit timer (and Docker's 10 seconds); the scheduler's 2 s run in parallel. Normally the whole shutdown takes well under a second. If the timer fires first, the process exits with 1 and the clicks still waiting are lost.
- **The tasks** (`createTasks` in `compose.ts`):

  | Name | First run | Every | Run |
  |---|---|---|---|
  | `click-retention` | 60 s after start | 24 h | `runRetention(database.db, { retentionDays: config.clickRetentionDays, signal, log: logger })` |
  | `session-purge` | 120 s after start | 24 h | `purgeExpiredSessions(database.db)`, then `sessions.purged` at `info` with `{ deleted }` |

  The first run shortly after start means a restart cannot skip a day.
- **One process.** The scheduler assumes one Shortforge process per database ([ADR 0002](../adr/0002-single-application-and-database.md)). Both tasks are idempotent deletes, so two processes running them by mistake would only repeat work; no lock is taken.

### Redirect module (issues 2, 6, 7, 10)

```ts
export interface RedirectDeps {
  db: Db;
  config: Config;                // publicUrl, homeUrl, publicStats
  clicks: Pick<Stats, 'deriveClickFields' | 'recordClick'>;
  log: Pick<Logger, 'warn' | 'error'>;
  /** Test seams. Defaults: findByKeyword of links, 3000, 4, 1000, 10 per minute. */
  findByKeyword?: (db: Db, keyword: string) => Promise<{ id: number; url: string } | undefined>;
  lookupTimeoutMs?: number;
  maxConcurrentLookups?: number; // amended: 4
  maxQueuedLookups?: number;     // amended in M5: 64
  maxConcurrentWrites?: number;
  maxQueuedClicks?: number;
  clicksPerAddressPerMinute?: number;
  now?: () => number;
}
export interface Redirect {
  /** For operations' not-found handler: every GET and HEAD outside /admin and /api/. */
  handlePublicPath(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply>;
  /** GET /, /robots.txt, /favicon.ico; the root onResponse hook that queues clicks; the onClose drain. */
  registerRoutes(app: FastifyInstance, options: { appFiles?: AppFiles }): void;
  /** The 404 and 503 pages; operations renders every HTML 404 and 503 with them. */
  pages: ErrorPages;
  /** Test seam: resolves when no click is waiting or being written. */
  clicksIdle(): Promise<void>;
}
export interface ClickJob { linkId: number; keyword: string; occurredAt: Date; fields: ClickFields }
export function createRedirect(deps: RedirectDeps): Redirect;

// links/admin-static.ts
export interface AppFiles {
  /** Sends a file of the built admin app with the given Cache-Control (fastify-static's own is off). */
  send(reply: FastifyReply, file: 'index.html' | 'favicon.ico', cacheControl: string): Promise<void>;
}
export const appFiles: AppFiles;   // reply.header('Cache-Control', cc).sendFile(file, { cacheControl: false })

// operations/http/errors.ts
export interface ErrorPages { notFound(): string; unavailable(requestId: string): string }
export interface NotFoundOptions {
  shellFallback?: …;                                                        // M2, unchanged
  publicPaths?: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;   // issue 2
  pages?: ErrorPages;                                                       // issue 7
}
```

#### Routing (issue 2, completed by issues 6 and 10)

Fastify's router picks the most specific route whatever the order of registration. The fixed routes `/`, `/robots.txt`, `/favicon.ico` and `/healthz`, the static files under `/admin/`, and every route under `/api/v1` are real routes. Everything else reaches the root not-found handler of operations, which now decides in this order:

1. `GET` or `HEAD` whose decoded path (`requestPath`, as the M2 shell fallback and the setup redirect read it) is `/admin` or under `/admin/`, with the admin app served: the shell (M2, unchanged);
2. `GET` or `HEAD` whose raw path (as `wantsProblem` reads it since M1) is not under `/api/` and is not `/healthz`, and that step 1 did not take, with `publicPaths` given: `redirect.handlePublicPath`;
3. anything else: `respondWithError(problem.notFound())`, which gives the Problem form under `/api/` and `/healthz` and the 404 page elsewhere.

A request whose percent-encoding is malformed (`/%zz`) never reaches the router; Fastify passes it to `frameworkErrors`, which, when `pages` is given (issue 7), answers the 404 page outside `/api/` instead of M1's HTML 400 page, so a malformed path looks like any other unknown path. Under `/api/` it stays the Problem 400.

The wildcard is the not-found path rather than a `GET /*` route because a `/*` route would also catch `GET /api/v1/<path that has only POST>` and turn the API's 405 and 404 Problems into HTML (decision 2). A consequence: the request log line of a public path has `route: null`, as every unmatched request had since M1, and never the path.

#### Path classification (`classify.ts`)

`classify(rawUrl)` works on `request.url` as received, without decoding:

1. A raw URL longer than 8,192 characters: `not-found`.
2. `path` is the part before the first `?`.
3. `path` matches `^/https?:/` (any case of the scheme): `prefix` (issue 10).
4. One trailing `/` is removed when the path is longer than `/`.
5. A path that ends in `+` or `%2B` (any case) is the `+` form: the rest after the leading `/` is the candidate keyword (`stats`, issue 10). Otherwise the whole rest is the candidate (`keyword`).
6. The candidate must pass `checkKeyword` of `src/shared/links.ts` (1 to 100 characters of `A-Za-z0-9_-`, not reserved in any case). A failure, which includes every reserved word, dotted names such as `.env`, `a b`, `%61bc`, `abc+all` and anything with a second `/`, is `not-found` without a lookup.

| Path | Class |
|---|---|
| `/abc`, `/abc/`, `/abc?utm_source=x` | keyword `abc` |
| `/Abc` | keyword `Abc` (case-sensitive) |
| `/abc+`, `/abc+/`, `/abc%2B`, `/abc+?x=1` | stats `abc` |
| `/https://example.com/a?b=1`, `/HTTP://x`, `/https:/x` | prefix |
| `/Admin`, `/API/x`, `/assets/x`, `/healthz/x`, `/API`, `/setup`, `/.env`, `/abc+all`, `/abc//`, `/mailto:a@b.c`, `/a%20b`, 101 characters | not-found |

The criterion "`/admin/nothing`-style reserved misses answer the 404 page" is read for the paths that reach redirect: `/admin/…` itself belongs to the admin app (its shell or, for a missing file, M2's plain 404), while `/Admin`, `/API/x`, `/assets/x` and `/healthz/x` reach the handler, fail step 6 (a reserved word, or a second `/`) and get the 404 page without a lookup. `/assets/…` is not a route of the application at all (the admin files live under `/admin/assets/`).

#### Redirect answers (`handler.ts`, `fixed.ts`)

Every answer also carries the root headers of M1 (`X-Request-Id`, the CSP, `nosniff`, the referrer policy, HSTS for an `https` `PUBLIC_URL`); from issue 10 the CSP holds `frame-ancestors 'none'` on every response. `HEAD` gets the same status and headers as `GET` and no body, and records no click.

| Request | Answer | Issue |
|---|---|---|
| `GET /{keyword}` of an existing link | `302`, `Location: new URL(link.url).href`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, `Content-Length: 0`, no body; the click is queued after the response | 2 |
| `GET /{keyword}`, unknown or not-found class | the 404 page (bare in issue 2, designed in issue 7) | 2, 7 |
| `GET /{keyword}+` of an existing link, `PUBLIC_STATS` true, admin app built | `200`, the admin app's `index.html`, `Cache-Control: no-store`, `X-Robots-Tag: noindex` | 10 |
| `GET /{keyword}+` otherwise (unknown, `PUBLIC_STATS` false, app not built) | the 404 page, the same bytes as for an unknown keyword; with `PUBLIC_STATS` false no lookup is made | 10 |
| `GET` of a prefix path | `resolvePrefixShorten(request.url)`; a result `p` gives `302`, `Location: ${PUBLIC_URL}${p}`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, no body; no result gives the 404 page. No lookup, nothing created | 10 |
| `GET /` | `302`, `Location: HOME_URL` when set, otherwise `/admin`; `Cache-Control: no-store` | 6 |
| `GET /robots.txt` (any query) | `200`, `text/plain; charset=utf-8`, `Cache-Control: public, max-age=86400`, body `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n` | 6 |
| `GET /favicon.ico` (any query) | `200`, `image/x-icon`, `Cache-Control: public, max-age=86400`, the product icon through `appFiles`; without the built app, the 404 page | 6 |
| Lookup fails with the database unreachable, or takes over 3 s | the 503 page | 2, 7 |
| Any other method on a public path (`POST /abc`) | the 404 page | 7 |

- **Lookup cap (amendment after review).** At most 4 keyword lookups run at once (`maxConcurrentLookups`, default 4). A lookup counts until its query ends, not until the visitor's 3 s limit, so a query that outlived its limit still counts. A lookup never queues for a pool connection itself: *since M5* one that finds the 4 places taken waits for a place in a first-in-first-out list of at most 64 within its 3 s limit, and the visitor gets the 503 page at once only when that list is full ("Amendments after M4"). A refusal is counted with the slow lookups in the once-a-minute `redirect.lookupSlow` line, and also in its own `redirect.lookupRefused` line. Pool budget: lookups at most 4, click writes at most 4, statistics reads at most 2: together the 10 connections of the pool, so no group can starve another and a flood of lookups cannot take every connection.
- **The lookup.** `findByKeyword(db, keyword)` raced against a timer of `lookupTimeoutMs` (3,000 ms), which covers the wait for a pool client (at most 2 s since M1) and the query ([ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md)). The timer answers by throwing `problem.unavailable()`; `redirect.lookupSlow` is logged at `warn` at most once per minute with the number of slow lookups in that minute. The query itself goes on, and the pool's server-side `statement_timeout` of 5 s (below) ends it, so its connection always comes back.
- **Statement timeout** (`operations/database.ts`, issue 2). `createDatabase` passes `statement_timeout: 5000` to `pg.Pool`, so every connection of the application has it. `runMigrations` issues `SET LOCAL statement_timeout = 0` in its transaction, next to its existing `lock_timeout`, because a migration may legitimately run longer. The statistics transactions keep their own `SET LOCAL statement_timeout = '5s'`; retention batches of 10,000 rows take well under a second. The importer of M5 sets its own `SET LOCAL` where a batch needs longer. An error of the lookup propagates to the root error handler, which answers 503 for `isDatabaseUnavailable` errors and 500 otherwise.
- **`Location`.** `new URL(link.url).href`: punycode host, percent-encoded path, the fragment kept. Every stored URL passed the M3 rules, so the parser accepts it; a throw would be a 500. The scheme is the stored one, whatever the scheme of the request (a request over plain `http` with an `https` `PUBLIC_URL` is still redirected to the stored URL). The query string of the request is not carried over.
- **No credential is read.** Cookies and `Authorization` are ignored on public paths; no answer sets a cookie.
- **No limit.** Redirects and the `+` shell are not rate limited ([ADR 0011](../adr/0011-built-in-rate-limiting.md)).

#### Click recording after the response (`handler.ts`, `click-writer.ts`, issue 2)

- The handler of a `GET` that answers a 302 for a keyword puts `{ linkId, keyword, occurredAt: new Date() }` in a `WeakMap` keyed by the request. `occurredAt` is the time of the request.
- A root `onResponse` hook, registered by `registerRoutes`, runs once the response has been sent. When the map holds the request and the status is 302, it first asks `writer.hasRoom()` (a full queue drops the click as `full` without deriving anything), then counts the click against the cap (below; over the cap drops it as `limit`), then calls `clicks.deriveClickFields(request.ip, userAgent, referer)` and `writer.enqueue({ …, fields })`.
- **The click cap.** `createAttemptLimit({ max: 10, timeWindowMs: 60_000, size: 10_000 })` of api, the same in-memory fixed-window store as the sign-in limits, keyed `${addressKey(request.ip)}:${linkId}` (an IPv6 address counts by its /64). `count` throwing means the eleventh click of that address on that link in the window: the visitor is redirected as always and the click is not recorded. Clients without a usable address share the key `unknown:<linkId>`. `request.ip` is the address Fastify resolved with `trustProxy` set to `TRUST_PROXY` (the first untrusted address from the right of `X-Forwarded-For` when the peer is trusted, the connection address otherwise); no CDN country header is read.
- The writer (`createClickWriter({ record, log, maxConcurrent: 4, maxQueued: 1000 })`) follows [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md): at most 4 `recordClick` calls at once, at most 1,000 jobs waiting in arrival order, one transaction per job.
  - A job that finds the queue full is dropped; drops are counted per reason and logged as `click.dropped` at `warn` with `{ dropped, reason }` (`full`, `limit`, `shutdown`), at most once per minute and reason (an `unref`'d timer).
  - A failed write logs `click.failed` at `error` with `{ keyword, linkId, err }` and is not retried. `recordClick` answering `false` (the link was deleted meanwhile) is not an error and logs nothing.
  - `registerRoutes` adds an `onClose` hook: `writer.drain(2000)`. It refuses new jobs, waits up to 2 seconds, then drops what is left and logs `click.dropped` with `reason: 'shutdown'` at once.
- Nothing of the address, user agent or referrer is in the job, so the raw values end with the request.

#### Pages (`pages.ts`, issues 2 and 7)

Self-contained HTML, `<!doctype html>`, `lang="en"`, an inline `<style>` (allowed by `style-src 'unsafe-inline'`), no script, no image, no external resource, light and dark through `prefers-color-scheme`. Every text comes from the catalogue and is escaped.
- **404 page** (`pages.notFound()`): "404", "Link not found", "This short link does not exist, or it was removed. Check the address and try again.", and a link "Go to the home page" to `/`. It holds nothing from the request, not even the request id (which stays in the `X-Request-Id` header), so the bytes are the same for every 404 and a hidden statistics page cannot be told from a missing link (decision 6). The string is built once. The headers of the hidden-`+` answer and of the unknown-keyword answer are the same set with the same values, apart from `X-Request-Id` and `Date`; a test compares them.
- **503 page** (`pages.unavailable(requestId)`): "Temporarily unavailable", "This page cannot be shown right now. Try again in a few minutes.", and "Request id: <code>…</code>".
- Issue 2 ships `pages.notFound()` with the M1 texts; issue 7 gives both pages their design and wires `pages` into operations: `send` in `errors.ts` renders HTML 404s with `pages.notFound()` and HTML 503s with `pages.unavailable(id)` when `pages` is given, and every HTML error page now carries `Cache-Control: no-store`. The generic 400 and 500 pages of operations are unchanged. `errorHandler` becomes `createErrorHandler(pages?)` and `createFrameworkErrors(config, pages?)`.

### Statistics endpoints (issues 8 and 9)

All in the `stats` feature, under `/api/v1`, JSON only, every answer with `Cache-Control: no-store` (the M1 scope hook). The Errors column lists the cases of the route; 401 for the authenticated routes, 429 for the scope's limits and 503 for an unreachable database or a query over 5 seconds apply as everywhere.

| Method and path | Auth | Request | Success | Errors | Issue |
|---|---|---|---|---|---|
| `GET /links/:id/stats` | `required` (session or key) | `params.id` as `GET /links/:id`; query `from`, `to`, `granularity` | 200 `LinkStats` | 400 `params.id`, `query.from`, `query.to`, `query.granularity`; 404 "This link does not exist." | 8 |
| `GET /stats` | `required` | query `from`, `to`, `granularity` | 200 `OverallStats` | 400 `query.*` | 8 |
| `GET /public/stats/:keyword` | `none` (listed public route, public limit 120 per minute per address) | `params.keyword`; query `from`, `to`, `granularity` | 200 `PublicLinkStats` | 404 (with `PUBLIC_STATS` false, a keyword that fails `checkKeyword`, or an unknown keyword; one text, "This link does not exist."); 400 `query.*`; 429 | 9 |

**Deviation (issue 9).** A keyword of more than 100 characters in the path is refused by the router (Fastify's default `maxParamLength` of 100) with `400`, as `GET /links/<101 characters>` is, before the route's keyword rule can answer 404. Every other cause of a missing link keeps the one 404 text. Changing the limit would be a global setting of `app.ts`; it is left as it is.

Order of checks on the public route: the public rate limit (429); the query schema, a `z.strictObject` of three optional strings, so an unknown parameter is a 400 (as on every route); `PUBLIC_STATS` false (404); the keyword rule (404); the date and granularity rules of `parseStatsQuery` (400); the cache; the gate (503, below); the lookup (404). No route writes, fetches a title or makes an outbound request.

**Read gate and public cache** (`figures.ts`, issues 8 and 9; [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md)). `createStats` makes one gate of 2 concurrent read transactions, shared by `getLinkStats`, `getOverallStats` and `getPublicLinkStats`. A call that cannot start within 1,000 ms throws `new ProblemError('unavailable', { retryAfter: 5, headers: { 'Retry-After': '5' } })`. Public reads get their own share of the gate: at most 1 of the 2 places, so a run of public cache misses cannot keep an admin read waiting; a public read that finds its place taken waits in the same list and is refused after the same 1,000 ms. The waiting list is bounded at 50: the 51st waiting read is refused at once with the same 503. With at most 4 click writes, 4 lookups and 2 statistics reads, the 10 pool connections are never exceeded by these three groups. Public answers are cached in memory for 60 seconds, at most 500 entries (least recently used out), keyed by keyword and the canonical query (`from`, `to`, `granularity` after defaults); a hit runs no query and passes no gate. Admin answers are never cached. A delete or rename can leave a public answer visible for up to 60 seconds; the `+` shell route itself looks the link up every time.

**Query** (`statsQuerySchema`, a `z.strictObject` of three optional strings, checked by `parseStatsQuery(raw, { today, timeZone })`, which throws `problem.validation` with `query.` fields and is unit-tested):

| Rule | Field and message |
|---|---|
| `from` or `to` not `YYYY-MM-DD`, not a real day, before 1970-01-01 or after 9999-12-31 | that field, "Use a date as YYYY-MM-DD" |
| `granularity` not `day`, `week` or `month` | `query.granularity`, "Choose day, week or month" |
| Defaults | `to` is today in `SITE_TIMEZONE`; `from` is 29 days before `to`; `granularity` is `day` |
| `to` after today | `query.to`, "The end date cannot be after today" |
| `from` after `to` | `query.to`, "The end date is before the start date" |
| More than 366 day points, 156 week points or 120 month points | `query.from`, "Choose a later start date or a coarser granularity: at most 366 days, 156 weeks or 120 months" |

A week bucket runs Monday to Sunday and a month bucket from the 1st; the first and last buckets are cut to the range, and the number of points counts the cut buckets. Today and every day are computed with `dayOf(now, SITE_TIMEZONE)` (decision 11).

**Answers** (`src/shared/stats.ts`; responses are plain `z.object`s; dates `YYYY-MM-DD` in the site time zone, instants ISO 8601 UTC):

```ts
const count = z.number().int().nonnegative();
const rangeSchema = z.object({ from: z.iso.date(), to: z.iso.date(), granularity: z.enum(['day', 'week', 'month']) });
const seriesSchema = z.array(z.object({ date: z.iso.date(), count }));             // first day of each bucket
const hoursSchema = z.array(z.object({ hour: z.iso.datetime(), count })).length(24);
const figureSchema = z.object({ hits: count, average: z.number().nullable() });     // rounded to 2 decimals
export const summarySchema = z.object({
  ranges: z.object({ '24h': figureSchema, '7d': figureSchema, '30d': figureSchema, all: figureSchema }),
  createdAt: z.iso.datetime().nullable(),                                            // null in OverallStats
  bestDay: z.object({ date: z.iso.date(), count }).nullable(),
}).meta({ id: 'StatsSummary' });
export const countriesSchema = z.object({
  items: z.array(z.object({ code: z.string().regex(/^[A-Z]{2}$/), name: z.string(), count })).max(20),
  other: count,     // clicks of the known countries not in items
  unknown: count,   // clicks without a country
}).meta({ id: 'CountryBreakdown' });
export const referrersSchema = z.object({
  items: z.array(z.object({ host: z.string(), count })).max(20),
  other: count,     // referred clicks of the hosts not in items
  direct: count,    // clicks without a referrer host
  referred: count,  // sum of items and other
}).meta({ id: 'ReferrerBreakdown' });
const breakdownFromSchema = z.object({ date: z.iso.date(), retentionDays: count });    // 0: kept forever
const linkPart = { keyword: z.string(), shortUrl: z.string(), url: z.string(), title: z.string().nullable(), createdAt: z.iso.datetime() };

export const linkStatsSchema = z.object({
  link: z.object({ id: z.number().int(), ...linkPart }),
  timezone: z.string(), range: rangeSchema, total: count,
  series: seriesSchema, last24Hours: hoursSchema, summary: summarySchema,
  countries: countriesSchema, referrers: referrersSchema, breakdownFrom: breakdownFromSchema,
}).meta({ id: 'LinkStats' });
export const publicLinkStatsSchema = z.object({
  link: z.object(linkPart),
  timezone: z.string(), range: rangeSchema, total: count,
  series: seriesSchema, last24Hours: hoursSchema, summary: summarySchema,
  countries: countriesSchema, breakdownFrom: breakdownFromSchema,
}).meta({ id: 'PublicLinkStats' });
export const overallStatsSchema = z.object({
  timezone: z.string(), range: rangeSchema, totalLinks: count, totalClicks: count,
  series: seriesSchema, last24Hours: hoursSchema, summary: summarySchema,
  countries: countriesSchema, referrers: referrersSchema, breakdownFrom: breakdownFromSchema,
}).meta({ id: 'OverallStats' });
```

The top 20 and the rest are separate members instead of an `Other` pseudo-entry, so a host or country named "Other" cannot collide with it, and `Unknown` is its own member, which the charts leave out and the tables list (decision 10). The public answer has exactly its ten members: no referrers, browsers, operating systems, devices, link id or user ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)). No answer holds an address.

**Figures.**

| Member | Source | Rule |
|---|---|---|
| `link` | `getLinkById` (links); the public route first `findByKeyword` | `shortUrl` from `shortUrlFor`. `title` as stored; the page shows the URL when it is `null` |
| `total` | `links.click_count` | All time, the importer's totals included |
| `totalLinks`, `totalClicks` | one `getLinkTotals(tx)` call (links) | The same source as the link list's `summary` |
| `series` | `click_daily` of the range | `buildSeries` fills every bucket, zero included, one point per bucket; one point stays one point; nothing is thinned |
| `last24Hours` | `click_events` | 24 hourly buckets ending with the current hour: `h0 = hourStart(now, SITE_TIMEZONE) − 23 h`, bucket `i` holds `[h0 + i h, h0 + (i + 1) h)`; `hour` is the bucket's start |
| `summary.ranges` | `24h`: the sum of `last24Hours`, average per hour (÷ 24). `7d` and `30d`: `click_daily` of the 7 and 30 days ending today, average per day (÷ 7, ÷ 30). `all`: `total`, average per day over the link's age in whole days (today − the creation day, both in the site time zone), `null` at 0 days and in `OverallStats` | Relative to today, whatever the range |
| `summary.bestDay` | `click_daily` of all time | The highest count; the earliest day among ties; `null` without clicks |
| `countries`, `referrers` | `click_events` from `breakdownFrom` to `to` | Top 20 by count, then by key in byte order; `other` and `unknown`/`direct` as above. Names from `countryName(code)` (`Intl.DisplayNames` in English; the code itself when it has no name) |
| `breakdownFrom` | | `date` is the later of `from` and the first whole day still inside the retention period (`dayOf(now − retentionDays days) + 1 day`); with retention 0 it is `from`. When it falls after `to`, the breakdowns are empty and no event query runs |

**SQL** (`figures.ts`). Every read of one answer runs in one `REPEATABLE READ READ ONLY` transaction that starts with `SET LOCAL statement_timeout = '5s'`; no statement of it starts after 10 s from the start of the read (checked in TypeScript before each statement), so a read of about seven statements holds its gate place for about 10 s at most (`StatsDeps.readLimitMs` is the test seam), so the figures agree and nothing runs long (as M3's list). Day bounds are instants from `dayStart` passed as `timestamptz` parameters; PostgreSQL does no time-zone arithmetic (decision 11). For one link (`$L`); the overall forms drop `link_id = $L` and sum over `day`:

```sql
-- series (rows of the range; buildSeries buckets them)
SELECT day, count FROM click_daily WHERE link_id = $L AND day BETWEEN $from AND $to ORDER BY day;
-- overall: SELECT day, sum(count)::bigint FROM click_daily WHERE day BETWEEN $from AND $to GROUP BY day ORDER BY day;

-- 7d and 30d
SELECT coalesce(sum(count) FILTER (WHERE day >= $today6), 0)::bigint, coalesce(sum(count), 0)::bigint
  FROM click_daily WHERE link_id = $L AND day BETWEEN $today29 AND $today;

-- best day
SELECT day, count FROM click_daily WHERE link_id = $L ORDER BY count DESC, day ASC LIMIT 1;
-- overall: SELECT day, sum(count) AS n FROM click_daily GROUP BY day ORDER BY n DESC, day ASC LIMIT 1;
-- (accepted unbounded: it aggregates every row of click_daily, one per link and active day. At
--  10,000 links with 200 active days each that is 2 million narrow rows, a hash aggregate of well
--  under a second; the 5-second timeout and the read gate bound it.)

-- last 24 hours ($h0 and $h24 = $h0 + 24 h are computed in TypeScript and passed as timestamptz)
SELECT floor(extract(epoch FROM occurred_at - $h0) / 3600)::int AS bucket, count(*)::bigint
  FROM click_events WHERE link_id = $L AND occurred_at >= $h0 AND occurred_at < $h24
  GROUP BY bucket;

-- breakdown counts ($b0 = dayStart(breakdownFrom), $t1 = dayStart(to + 1 day))
SELECT count(*)::bigint AS total,
       count(*) FILTER (WHERE country IS NULL)::bigint AS unknown,
       count(*) FILTER (WHERE referrer_host IS NULL)::bigint AS direct
  FROM click_events WHERE link_id = $L AND occurred_at >= $b0 AND occurred_at < $t1;

-- top 20 countries (the referrer query is the same over referrer_host)
SELECT country AS key, count(*)::bigint AS n, sum(count(*)) OVER ()::bigint AS known
  FROM click_events WHERE link_id = $L AND occurred_at >= $b0 AND occurred_at < $t1 AND country IS NOT NULL
  GROUP BY country ORDER BY n DESC, key COLLATE "C" LIMIT 20;
```

`other` is `known` minus the sum of the 20 rows (0 without rows); `referred` is `known` of the referrer query. `bigint` results are converted with `Number()`. No query reads more than the link's daily rows or its events of the range ([ADR 0004](../adr/0004-data-model-integrity.md), stats rule "no query reads a link's whole event history").

**OpenAPI.** The three operations under the tag `stats`; components `LinkStats`, `PublicLinkStats`, `OverallStats`, `StatsSummary`, `CountryBreakdown`, `ReferrerBreakdown`; the public operation with `security: []`, as `GET /site`.

### Logs

The request log line is M1's: method, route pattern (`null` for every public path), status and duration. M4 adds these lines, all through the catalogue and the M1 serializers:

| Line | Level | Fields | Written by |
|---|---|---|---|
| `click.failed` | `error` | `keyword`, `linkId`, `err` | click writer (issue 2) |
| `click.dropped` | `warn` | `dropped`, `reason` (`full`, `limit`, `shutdown`) | click writer, at most once per minute and reason; a drop after the drain began is logged at once as `shutdown` (issue 2) |
| `redirect.lookupSlow` | `warn` | `count` | handler, at most once per minute (issue 2) |
| `redirect.lookupRefused` | `warn` | `count` | handler, at most once per minute: the lookups refused because 64 already waited, also counted in `redirect.lookupSlow` (M5) |
| `stats.countryDbMissing`, `stats.countryDbInvalid` | `warn`, `error` | none | `openCountryDb`, once (issue 1) |
| `retention.done`, `retention.off` | `info`, `debug` | `deleted`, `retentionDays`, `durationMs` | `runRetention` (issue 4) |
| `scheduler.taskDone`, `scheduler.taskOverlap`, `scheduler.taskFailed` | `info`, `warn`, `error` | `task`, `durationMs` or `err` | scheduler (issue 5) |
| `sessions.purged` | `info` | `deleted` | the `session-purge` task (issue 5) |
| `stats.readTimeout` ("A statistics read took too long and was stopped") | `warn` | `requestId`, `sqlstate` (`57014`) | the figure reads, when a statement or the whole read runs over its time; the request answers 503 with `Retry-After: 5` (issue 8) |

No line holds a path, a query string, a client address, a user agent, a referrer, a long URL or a title ([ADR 0013](../adr/0013-logging-and-health.md)). The keyword is allowed, as the redirect decision asks for it. There are no new audit events: a click is not a user action.

### Shared modules

- **`src/shared/days.ts`** (issue 1): `dayStart(date, timeZone): Date`, `dayStartOf(year, month, day, timeZone)` and `nextDayStart(date, timeZone)` (moved from `links/days.ts` as merged with #85, unchanged, with their tests; `links/list.ts` imports them from here), `dayOf(instant, timeZone): string` (the `YYYY-MM-DD` of the instant in the zone, through one cached `Intl.DateTimeFormat` per zone), `addDays(date, n): string` and `hourStart(instant, timeZone): Date` (the instant minus the zone's minutes, seconds and milliseconds of that instant, right for zones with half-hour offsets). The admin app uses the same functions for presets.
- **`src/shared/stats.ts`**: `clickFieldsSchema`, `DEVICES`, `statsQuerySchema`, `STATS_BOUNDS = { day: 366, week: 156, month: 120 }`, `countPoints(from, to, granularity)`, the answer schemas above.
- **`src/shared/countries.ts`** (issue 8): `countryName(code)` and `flagEmoji(code)` (two regional-indicator symbols; decorative, `aria-hidden` in the app).

### Strings

New catalogue namespaces: `stats.*` (query messages, log lines), `redirect.*` (log lines), `scheduler.*`, `sessions.purged`, `page.linkNotFound.*`, `page.unavailable.*`, `web.stats.*` and `web.about.geo*`. Texts the user sees, among others:

| Key | Text |
|---|---|
| `page.linkNotFound.title` | Link not found |
| `page.linkNotFound.text` | This short link does not exist, or it was removed. Check the address and try again. |
| `page.linkNotFound.home` | Go to the home page |
| `page.unavailable.title` | Temporarily unavailable |
| `page.unavailable.text` | This page cannot be shown right now. Try again in a few minutes. |
| `stats.dateInvalid` | Use a date as YYYY-MM-DD |
| `stats.granularityInvalid` | Choose day, week or month |
| `stats.toInFuture` | The end date cannot be after today |
| `stats.toBeforeFrom` | The end date is before the start date |
| `stats.tooManyPoints` | Choose a later start date or a coarser granularity: at most 366 days, 156 weeks or 120 months |
| `web.stats.tabTraffic`, `tabLocations`, `tabSources`, `tabShare` | Traffic statistics, Traffic location, Traffic sources, Share |
| `web.stats.noTraffic` | No traffic yet. Get some clicks first! |
| `web.stats.noCountries` | No country data. |
| `web.stats.noReferrers` | No referrer data. |
| `web.stats.breakdownFrom` | Country and source details cover {from} to {to}. Older clicks keep only their daily counts (kept for {days} days). |
| `web.stats.created` | Created {date} (about {days} days ago) · Times in {zone} |
| `web.stats.chartDay` | Clicks per day, {from} to {to} (also `chartWeek`, `chartMonth`, `chartHour`: Clicks per hour, last 24 hours) |
| `web.stats.showTable`, `hideTable` | Show as table, Hide table |
| `web.stats.unknown`, `other`, `direct`, `referred` | Unknown, Other, Direct, Referrer |
| `web.stats.loadFailed` | The statistics could not be loaded. Try again later. |
| `web.stats.tooMany` | Too many requests from your address. Try again in a minute. |
| `web.stats.geoAttribution` | IP geolocation by DB-IP |
| `web.stats.publicPage` | Public statistics page |
| `web.about.geo` | Geolocation database: IP geolocation by DB-IP, licensed CC BY 4.0, release {month}. Countries come from this file and are never looked up online. |
| `web.about.geoMissing` | This build has no geolocation database. Clicks are recorded without a country. |

The `noscript` notice "This page needs JavaScript to show its figures." is written in `src/web/index.html` itself, the one text outside the catalogue, because it must show without any script (decision 17).

### Screens

Each mockup is a self-contained HTML file using the M2 theme (primary `blue.8` `#1971c2`, dimmed `gray.7`, error `red.9`) and real texts; the prototypes it follows were approved earlier.

| Screen | Route | Components (Mantine) | States | Follows | Mockup | Issue |
|---|---|---|---|---|---|---|
| Public statistics | `/{keyword}+` (outside `/admin`, its own root, no shell, no session) | `Container`; header `Paper` with `h1` (title, else the long URL), short URL as text, long URL through `OutboundLink` (truncated, `Tooltip`; a Unicode host adds "Shown in browsers as xn--…"), created line with zone; `Tabs` (Traffic statistics, Traffic location, Share) whose panels carry the ids `stat_tab_traffic`, `stat_tab_locations`, `stat_tab_share`; Traffic: three KPI `Paper`s (Total clicks; Last 7 days with per-day average; Best day), `SegmentedControl` range (Last 24 hours, 7 days, 30 days, 12 months, All time), `SegmentedControl` granularity (Day, Week, Month; options beyond the bounds disabled; hidden for 24 hours), `ClicksChart` (Mantine `LineChart` in a `role="img"` box with its name), `FigureTable` behind "Show as table" (`aria-expanded`), `SummaryList`; Locations: `BreakdownChart` (`DonutChart` of the top 20 and Other, Unknown left out), `Table` with flag, code, country, clicks (Unknown and Other rows last), the `breakdownFrom` note; Share: read-only `TextInput` short URL with `CopyButton`, long URL, statistics URL, the M3 `ShareBox`; footer line "IP geolocation by DB-IP" linking to `https://db-ip.com` | loading (`Loader`, `aria-busy`); no clicks ("No traffic yet. Get some clicks first!", "No country data."); error (`Alert` with request id and "Try again"); 429 ("Too many requests from your address. Try again in a minute."); unknown fragment (first tab, fragment rewritten); no JavaScript (the `noscript` notice); unknown keyword and `PUBLIC_STATS=false` never reach the page (server 404) | public statistics prototype | [public-stats.html](M4-screens/public-stats.html) | 11 (placeholder in 10) |
| Link statistics panel | inside `section#stats` of `/admin/links/:id` | "Times in {zone}" and "Public statistics page" link (only when `publicStats` of `GET /site`, which the admin app already loads through `useSite`); `Tabs` (Traffic statistics, Traffic location, Traffic sources), fragments `#stat_tab_traffic`, `#stat_tab_locations`, `#stat_tab_sources`; Traffic as on the public page plus a "Custom" range with two `TextInput type="date"` (From, To) and `Button` Apply, a fourth KPI "Per day since creation", the best day highlighted in the table ("best day" `Badge` and bold row; with week or month granularity, the bucket that holds it); Locations as on the public page; Sources: two `BreakdownChart`s (referrer hosts top 20 and Other; Direct vs Referrer) each with its `Table`, hosts as plain text | loading (`Skeleton`); no clicks; no clicks in the window ("No referrer data." only then; with only direct traffic the direct figure shows); range over the bounds (the server's message under From, `Alert`, no chart); error; link deleted meanwhile ("This link does not exist."); signed out (the shell's `RequireSession` sends to Login) | link statistics prototype, without Technology and the same-URL option (M6) | [link-stats-panel.html](M4-screens/link-stats-panel.html) | 12 |
| 404 page | any public path the redirect cannot answer; server HTML | heading code, `h1`, sentence, link to `/` | one state; the same bytes for every 404 | not-found prototype | [not-found.html](M4-screens/not-found.html) | 7 |
| 503 page | public paths while the database is unreachable; server HTML | `h1`, sentence, request id | one state | none (the M1 generic page) | [not-found.html](M4-screens/not-found.html) (second frame) | 7 |
| About: geolocation | `/admin/about` | new `Paper` "Geolocation database" between Site name and Third-party software, built from the component with a `date`; "DB-IP" links to `https://db-ip.com` and "CC BY 4.0" to `https://creativecommons.org/licenses/by/4.0/` | file present (attribution, licence, release month, link); file missing (development) | M2 About mockup | [about.html](M4-screens/about.html) | 3 |

**Changes from the prototypes.**
- Public page footer: the DB-IP line is followed by a "CC BY 4.0" link to `https://creativecommons.org/licenses/by/4.0/`, a deliberate addition to the static line of the mockup, because the attribution has to name its licence.
- Public page: the long URL becomes an anchor only through the M3 `OutboundLink` (`^https?://` checked in the browser too); the donut shows the top 20 and Other, not the top 5; the KPI "Best day" shows the date in the M2 format ("Oct 14, 2026"); the share box is the M3 `ShareBox` ("Share with Twitter", "Share with Facebook", counter "{n} / 280"), so both pages share one; the footer carries the DB-IP line; the granularity control is hidden for "Last 24 hours".
- Admin panel: no Technology tab and no same-URL option (M6); the header lines of the prototype are the detail page's own (title, URLs, created), so the panel does not repeat them; a Custom range is added, which the criterion "a range longer than the bounds is refused with the error shown" needs.
- 404 page: the link goes to `/`, which leads to `HOME_URL` or `/admin`.

**Admin app structure.**
- **Two roots, one build** (issue 10). `main.tsx` keeps the providers and chooses by `location.pathname`: under `/admin` it lazy-loads `app/AdminRoot.tsx` (the former body, with `BrowserRouter basename="/admin"`); anywhere else it lazy-loads `stats/PublicStatsRoot.tsx`. Vite splits the two, so a visitor of `/abc+` loads React, Mantine and the statistics chunk, not the admin screens ([ADR 0020](../adr/0020-packaging-admin-app-and-country-database.md): the shell is the admin app's `index.html`). `PublicStatsRoot` reads the keyword from the path (`/^\/([A-Za-z0-9_-]{1,100})(?:\+|%2B)\/?$/i`) and renders the page in a `BrowserRouter` without basename, for `useSearchParams`.
- **Charts** (`stats/charts/`, issue 11): `ClicksChart` (`LineChart`), `BreakdownChart` (`DonutChart`) and `FigureTable`. Each chart sits in a box with `role="img"` and an `aria-label` naming what it shows and its range, and has a table with the same numbers behind "Show as table". Colours never carry meaning alone: every slice is named in its table. `@mantine/charts` and its styles are imported only by these files, so the chart code is one lazy chunk shared by both pages.
- **State in the URL** (`statsState.ts`). `range` (`24h`, `7d`, `30d`, `12m`, `all`, or absent for a custom range), `from` and `to` (custom, admin only), `granularity`; the active tab in the fragment. A preset sends `from` and `granularity` and leaves `to` to the server's today, so a browser clock past midnight cannot cause a 400; a custom range sends both dates. Changing range, granularity or tab replaces the history entry.
- **Presets** (`ranges.ts`, pure, with today and the creation day in the site time zone from `dayOf`): 7 days (today − 6), 30 days (today − 29), 12 months (the 1st of the month 11 months back, granularity `month`), All time (from the creation day; granularity `day` up to 366 days, `week` up to 156 weeks, else `month`; a link older than 120 months starts at the 1st of the month 119 months back and the chart says "Showing the last 10 years"), Last 24 hours (the hourly chart from `last24Hours`, no granularity). Granularities whose point count exceeds `STATS_BOUNDS` are disabled.
- **Auto-selection** (public page only, when the URL has no `range`): the page loads the 30-day answer and opens on Last 24 hours if `summary.ranges['24h'].hits > 0`, else 7 days if `7d` has hits, else 30 days if `30d` has hits, else 12 months if `all` has hits and the 12-month answer has hits, else All time if `all` has hits, else 30 days. The admin panel always opens on 30 days, `day`.
- **Fragments.** On the public page an unknown fragment opens the first tab and is rewritten to `#stat_tab_traffic`. In the admin panel only fragments starting with `#stat_tab_` belong to the tabs: an unknown one opens the first tab and is rewritten, while the detail page's own anchors (`#stats`, `#share`) are left alone; a tab fragment scrolls the statistics section into view.
- **Registration** (issue 12): `panels.tsx` gains `{ id: 'stats', order: 10, render: (link) => <LinkStatsPanel link={link} /> }`. The detail page is not edited.
- **Queries**: `usePublicStats(keyword, search)` with key `['publicStats', keyword, search]`; `useLinkStats(id, search)` with key `['linkStats', id, search]`; refetch on window focus off; retry off (as everywhere). The link list's create, edit and delete already invalidate `['links']`; after a delete the detail page leaves, so no statistics query needs invalidating.
- **Dates and numbers** in the site time zone and the browser locale: `formatCount` (M3) for counts, one decimal for averages, the M2 date format for days, `HH:mm` in the site zone for hours.
- **Titles and focus.** The public page's document title is "Statistics of {short URL without scheme} · {site name}" (`GET /site`, public); one `h1` per page; the tabs are Mantine `Tabs` (arrow keys, `role="tablist"`).
- **About** (issue 3): the geolocation `Paper` reads the component whose `date` is set from `GET /about`'s `components`; without it, the "no database in this build" text.

### Operator documentation touched in M4

- **README, "Short links and statistics"** (issues 2, 6, 10): what a visitor sees (302 without caching, the `+` page, the 404 page); that `HEAD` requests are not counted and bots are counted with the device "bot"; `PUBLIC_STATS`; `/robots.txt`; prefix shortening by typing.
- **README, "What a click stores"** (issues 1 and 4): time, country, referrer host (an address as referrer counts as direct), browser and operating system from a fixed list of names (else "Other"), and device type; no address, no full user agent, no full referrer; events are deleted within a day after they pass `CLICK_RETENTION_DAYS`, and old database backups still hold them, so keep backups no longer than the retention period (or delete older ones); after a first run that deletes many events, `VACUUM click_events` returns the space at once, otherwise autovacuum does it in time; `CLICK_RETENTION_DAYS` (default 180, `0` keeps events forever) and that daily counts stay as long as the link; `SITE_TIMEZONE` and that changing it does not re-cut past days; `TRUST_PROXY` must name the proxy so countries are right; the README section "Privacy and GDPR" of M5 builds on this.
- **README, "Abuse"** (issue 2): a short link is an open redirect by nature (see "Error handling and edge cases"); give accounts only to people you trust, since every user can create links that carry your domain's reputation; anyone can preview a target by adding `+` to a short link; to find every link to a reported target, search the link list by URL; delete a reported link and it stops at once (no cache, no-store); `HOME_URL`. Rate limits for public paths in Caddy need a third-party module (such as `caddy-ratelimit`) and a custom Caddy build; for sizing, one redirect costs one indexed lookup of about a millisecond, so the reference machine serves hundreds of redirects a second, far above the target of a few thousand a day. One address's clicks on one link are recorded at most 10 times a minute.
- **README, "Updating the country database"** (issue 3): change `month`, `url`, `sha256` and the probe in `scripts/country-db.json` in one pull request; the build fails on a wrong checksum or a probe mismatch; the About screen shows the month. DB-IP removes old monthly files after some time, so a build of an old pin can fail; CI downloads the file again on every image build that misses the Docker cache, so a vanished file shows up there first, and the fix is a newer pin.
- **Caddyfile** (issue 10): the log filter's `request>uri` rule becomes `regexp "(?i)^(?:[a-z]+://[^/]*)?/(?:https?|%68ttps?):.*$|[?].*$" ""`, so a prefix-shortening URI (which holds a whole target URL, also in absolute form or with a percent-encoded scheme) is emptied like a query string in Caddy's own error lines; the CI log check gains a `/https://probe.example/x` request.

## Data

**Migration order.** One migration, generated by `drizzle-kit generate --name click_stats` from `src/server/stats/schema.ts` (matched by `./src/server/*/schema.ts`), appended to the journal after `0003_links`. The Drizzle columns are `bigint(…, { mode: 'number' })` for ids, `char('country', { length: 2 })`, `date('day', { mode: 'string' })` (so days stay `YYYY-MM-DD` strings and no `Date` meets a time zone) and `integer('count')`.

| Order | File | Issue | Creates |
|---|---|---|---|
| 1 | `drizzle/0004_click_stats.sql` | 1 | `click_events`, `click_daily`, their constraints, foreign keys with `ON DELETE CASCADE` and indexes |

```sql
-- 0004_click_stats.sql
CREATE TABLE "click_events" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "click_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "link_id" bigint NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "country" char(2),
  "referrer_host" text,
  "browser" text,
  "os" text,
  "device" text,
  CONSTRAINT "click_events_country_format" CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$'),
  CONSTRAINT "click_events_referrer_host_format" CHECK ("referrer_host" IS NULL OR (char_length("referrer_host") BETWEEN 1 AND 253 AND "referrer_host" = lower("referrer_host"))),
  CONSTRAINT "click_events_browser_length" CHECK ("browser" IS NULL OR char_length("browser") BETWEEN 1 AND 64),
  CONSTRAINT "click_events_os_length" CHECK ("os" IS NULL OR char_length("os") BETWEEN 1 AND 64),
  CONSTRAINT "click_events_device_value" CHECK ("device" IS NULL OR "device" IN ('desktop', 'mobile', 'tablet', 'bot', 'other'))
);
--> statement-breakpoint
CREATE TABLE "click_daily" (
  "link_id" bigint NOT NULL,
  "day" date NOT NULL,
  "count" integer NOT NULL,
  CONSTRAINT "click_daily_link_id_day_pk" PRIMARY KEY("link_id","day"),
  CONSTRAINT "click_daily_count_positive" CHECK ("count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_link_id_links_id_fk"
  FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "click_daily" ADD CONSTRAINT "click_daily_link_id_links_id_fk"
  FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "click_events_link_occurred_idx" ON "click_events" USING btree ("link_id","occurred_at");
--> statement-breakpoint
CREATE INDEX "click_events_occurred_at_idx" ON "click_events" USING btree ("occurred_at");
--> statement-breakpoint
CREATE INDEX "click_daily_day_idx" ON "click_daily" USING btree ("day");
```

| Table | Owner | Rules |
|---|---|---|
| `click_events` | stats | One row per click inside the retention period. Only the time and five coarse fields; `country` two upper-case letters; `referrer_host` lower case, at most 253 characters; `browser` and `os` at most 64; `device` one of five values; all nullable. Removed with the link |
| `click_daily` | stats | Clicks per link and day in `SITE_TIMEZONE` at write time; a row exists only with a count of 1 or more. Kept as long as the link; removed with it |

- **Indexes.** `click_events (link_id, occurred_at)` serves every per-link window and the cascade on delete; `click_events (occurred_at)` serves the retention delete and the overall windows; the primary key `(link_id, day)` serves per-link series, sums and the cascade; `click_daily (day)` serves the overall series; it is one index more than the two that the statistics target named, added on purpose for `GET /stats`. Every click also updates `links.click_count`, whose index `links_click_count_idx` (M3) is updated with it; at a few thousand clicks a day that is negligible.
- **Personal data.** No IP address, user agent, full referrer, cookie, session or visitor id exists in either table ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)). The event fields are coarse and expire with `CLICK_RETENTION_DAYS`; daily counts hold no personal data.
- **Consistency.** For native clicks, `links.click_count` and the sum of `click_daily.count` agree, because one transaction writes both. Imported links may carry a total larger than their days (the importer's choice in M5); the shown total is always `click_count`.
- **Time zone changes.** A changed `SITE_TIMEZONE` does not re-cut stored days; new clicks use the new zone, and the hourly and breakdown windows are cut in the new zone at once ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)).
- **Times** are written by the application (`occurred_at` is the request time); no column has a default.

**Existing data.** Nothing to move: no click existed before M4, and every link has `click_count` 0 (only the importer of M5 sets another).

## Error handling and edge cases

**Answers by cause.**

| Cause | Answer |
|---|---|
| Unknown keyword, malformed path, reserved or dotted name, `abc+all` | 404 page, `Cache-Control: no-store` |
| `+` page with `PUBLIC_STATS=false` | the same 404 page, byte for byte |
| Database unreachable during a lookup | 503 page with the request id |
| Lookup over 3 s (waiting list and pool wait included); 64 lookups already waiting (at once) | 503 page; `redirect.lookupSlow` within a minute, and `redirect.lookupRefused` for the latter |
| Malformed percent-encoding outside `/api/` | 404 page |
| More than 10 clicks a minute from one address on one link | redirected; the extra clicks not recorded (`click.dropped`, `limit`) |
| Two statistics reads already running for over 1 s | 503 with `Retry-After: 5` |
| Any statement over 5 s | cancelled by PostgreSQL; the request answers 503 or 500 |
| Any other error in a public path | operations' 500 page with the request id |
| Click write fails | the visitor already has the 302; `click.failed` with keyword and link id; nothing written |
| 1,000 clicks waiting | the new click is dropped; `click.dropped` within a minute |
| Link deleted between lookup and write | nothing written, nothing logged |
| Statistics query parameter invalid | 400 with `query.<name>`; no SQL runs |
| Unknown link id on `GET /links/:id/stats` | 404 "This link does not exist." |
| Public endpoint: `PUBLIC_STATS=false`, invalid or unknown keyword | 404 "This link does not exist." |
| The 121st public call in a minute from one address | 429 with `Retry-After` |
| A statistics query over 5 s, or a whole read over 10 s | 503 `unavailable` with `Retry-After: 5` |
| Country file missing or invalid | warning or error at startup; clicks recorded without a country |
| Retention task fails | `scheduler.taskFailed`; retried 24 hours later |

**Edge cases.**
- **Case.** `/Abc` and `/abc` are two links. `/ABC+` is the `+` page of `ABC`.
- **Trailing slash and query.** `/abc/`, `/abc?utm_source=x` and `/abc/?x` redirect like `/abc`; the query is not passed on. `/abc//` is a 404.
- **Encoded paths.** The path is classified raw: `/%61bc` is a 404, never the link `abc`, so no decoding can make two paths reach one link or a reserved word.
- **`HEAD`.** Same status and headers, no body, no click, also for `+` and prefix paths. Link-preview crawlers that use `HEAD` are therefore not counted; those that use `GET` are counted as `bot` when `isbot` knows them.
- **A shared link with tracking parameters** redirects without them; the target gets no query it did not have.
- **Midnight.** A click waiting in the writer near midnight is counted on the day of the request (`occurredAt`), in `SITE_TIMEZONE`.
- **Daylight saving.** Day boundaries come from `dayStart`; hourly buckets are 3,600 seconds of real time, so on a change day the hour labels repeat or skip, as the wall clock does.
- **Clock and retention.** Breakdowns start at `breakdownFrom`; the page says so, so a viewer is not misled after the retention period. With retention 1, `breakdownFrom` is today, so breakdowns cover today only; the rest of yesterday is not shown although some of its events may still exist.
- **A link younger than the range.** Days before its creation are zero; a young link still has a 30-day chart.
- **Imported links older than ten years.** "All time" shows the last 120 months and says so.
- **Referrers.** `android-app://…`, `about:blank` and a referrer on the site's own host count as direct. A referrer with a user name in its authority keeps only the host.
- **Spoofed `X-Forwarded-For`.** Ignored unless the connection comes from a `TRUST_PROXY` entry; then only the first untrusted address from the right is used. A wrong country is possible when the operator sets `TRUST_PROXY` wrongly; `/healthz` shows the resolved address (M1).
- **Open redirect.** A shortener redirects anywhere by design. The limits are: only signed-in users and keys create links ([ADR 0015](../adr/0015-signed-in-users-only-create-links.md)); targets are `http` or `https` only, checked at creation and by the `links_url_scheme` constraint, so `javascript:` and `data:` can never be a `Location`; no request parameter chooses a target (the query string is ignored; the prefix form redirects only to this site's `/admin/new`, where nothing is created without a signed-in confirmation); `/` goes only to the operator's `HOME_URL`. The `+` page lets anyone see a target before visiting it. A reported link is deleted and stops at once, because nothing caches the redirect. The README "Abuse" section says this.
- **Count inflation.** One address's clicks on one link are recorded at most 10 times a minute; more requests still redirect. Many addresses can still inflate a count; the figures are clicks, not verified visitors.
- **Keyword probing.** Redirects are not rate limited ([ADR 0011](../adr/0011-built-in-rate-limiting.md)); each probe costs one indexed lookup, and pool use stays bounded by the lookup limit and the statement timeout. Operators who want a limit add it in Caddy (with a module). Random keywords of length 6 or more make probing slow (M3).
- **Huge prefix paths.** A raw URL over 8,192 characters is a 404; Node's 16 KB header limit stops longer ones earlier. Longer targets than 2,048 characters are refused by the quick-shorten form anyway.
- **Statistics of a deleted link.** The panel shows "This link does not exist."; the detail page itself already handles the 404 of the link.
- **Stale admin tab and `PUBLIC_STATS=false`.** The panel hides the public page link; the public endpoint answers 404.

## Testing approach

The levels are those of M1 to M3: unit (Vitest, no database), integration (Vitest with Fastify `inject` on a real PostgreSQL, `*.integration.test.ts`, one fresh database per file), contract (`expectContract` on every JSON answer, header assertions on every redirect answer), component (Vitest with jsdom) and end to end (Playwright on the image). No test reaches the internet: links point at `.test` and `.invalid` hosts, redirects are never followed by test clients (`maxRedirects: 0` or `inject`), and the country file in tests is a fixture.

**Test seams.** Dependencies are injected, as in M3.
- `createStats({ db, config, log, countries, now })`: `countries` is an `openCountryDb` over the fixture file or a stub `CountryLookup`; `now` is a fixed or stepping clock.
- `createRedirect({ …, findByKeyword, lookupTimeoutMs, maxConcurrentWrites, maxQueuedClicks })`: a lookup that waits forever with a 50 ms limit tests the 503; a writer of 1 and a queue of 2 test the drops. `clicksIdle()` lets an integration test wait for the writes instead of sleeping.
- `createScheduler({ log, timers, now })` with Vitest fake timers.
- **Fixture country file** (`src/server/test/mmdb.ts`): `writeCountryFixture(path, networks)` writes a minimal MMDB file (an IPv6 search tree with the IPv4 subtree at `::/96`, 24-bit records, a data section of `{ country: { iso_code } }` maps, the metadata section). The fixture maps `81.2.69.0/24` to `GB`, `2001:218::/32` to `JP`, `216.160.83.0/24` to `US` and nothing else. Its own unit test reads it back with `maxmind`'s `Reader`, so the writer is checked by the real reader.
- `statsApp(db, config?, deps?)` (`src/server/test/stats.ts`) builds the app with accounts (fake passwords), links (`fetchTitle` null), stats (fixture countries) and redirect; `clickFrom(app, keyword, { remoteAddress, forwardedFor, userAgent, referrer, method })` sends one request with `inject`.
- **Privacy scan helper**: `expectNoTrace(db, lines, values)` reads every text column of every table (from `information_schema.columns`) and every captured log line and fails if any holds one of the values (the test address, the user agent, the referrer path).

**Contract tests.** `GET /links/:id/stats` 200, 400 (`params.id`, each query rule), 401, 404; `GET /stats` 200, 400, 401; `GET /public/stats/:keyword` 200, 400, 404 (three causes), 429. The public 200 is also checked for its exact key set at every level of `link`. The OpenAPI test checks the three operations under `stats`, the six components, and `security: []` on the public one. Redirect answers are checked by `expectRedirect(response, location)` (302, `Location`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, empty body, no `Set-Cookie`) and `expectNotFoundPage(response)` (404, HTML, `no-store`, the exact bytes of `pages.notFound()`).

**Authentication matrix.** Issue 8 adds `GET /links/:id/stats` and `GET /stats` to the "either" rows (no credential 401; a session passes with or without `Origin`, as for every `GET`; a key passes; a revoked key 401; a bad Bearer with a valid cookie 401). Issue 9 adds `GET /public/stats/:keyword` to the public rows next to `GET /site` (no credential, a session and a key all get the same 200; the public limit counts). Issue 2 adds a "public path" row: `GET /<keyword>` and, from issue 10, `GET /<keyword>+` answer the same with no credential, a valid session cookie, a valid key and a revoked key, and never set a cookie.

**Absence checks.** No route or file answers `*.php`, `/yourls-go.php`, `/yourls-infos.php` or `/abc+all`; no `GET` of the stats feature writes (each test counts the rows of `links`, `click_events` and `click_daily` before and after); the public routes make no outbound connection (the `forbid-outbound` helper of M3); no setting turns recording off (the config key set is still the eleven names).

**Time limits.** `deriveClickFields` on a 16 KB user agent and a 16 KB referrer runs under 5 ms after one warm-up call.

| Issue | Unit | Integration (PostgreSQL) | Contract, component and end to end |
|---|---|---|---|
| 1 Click model and recordClick | `deriveClickFields` answers exactly the five keys; country from the fixture for an IPv4, an IPv6 and an IPv4-mapped address; private (`10.0.0.1`), `unknown`, `fe80::1%eth0` and unlisted addresses `null`; a lookup that throws gives `null`; referrer rules: none, empty, `not a url`, `ftp://x`, `android-app://x`, `https://SHO.RT./x` with `PUBLIC_URL` `https://sho.rt` (direct), `https://user:pw@News.Example.org:8443/a?b` gives `news.example.org`, `https://bücher.example/` gives `xn--bcher-kva.example`, a 300-character host `null`; user agents of desktop Chrome, iPhone Safari, iPad, Android, a smart TV (`other`), Googlebot and an empty one; a user agent `Acme-Tracker-u12345/1.0 (x)` gives browser and OS `Other`; IP-literal referrers (`http://192.168.1.5:8080/`, `http://[::1]/`) give `null`; `isbot` and Bowser receive the same 512-character string (a bot marker after character 512 is not seen); no throw on a 16 KB header; `clickFieldsSchema` refuses a browser outside the list with `TypeError('click fields invalid: browser')`, whose message holds no value; `dayOf` and `hourStart` in `UTC`, `Europe/Berlin` (both change days), `Asia/Kolkata` (half-hour offset); the fixture writer read back by `maxmind` | Migration: tables, constraints, both foreign keys with `CASCADE`, three indexes (from `information_schema` and `pg_indexes`); no column named like `ip`, `address`, `user_agent` or `referrer`; the database refuses `country` `de`, a 254-character host, an upper-case host, a 65-character browser, device `robot` and a count of 0 by direct `INSERT`; `recordClick`: one event with the five fields, `click_daily` 1 then 2, `click_count` raised, all in one transaction; a click at 23:30 UTC on a winter day with `SITE_TIMEZONE=Europe/Berlin` lands on the next day; a forced failure (a test trigger that raises on `click_events`) leaves all three unchanged; with a `tx` that is rolled back nothing remains, and `recordClick` issued no `BEGIN` of its own (`pg_stat_activity` and a statement counter); a deleted link answers `false` and writes nothing; deleting a link removes its events and days; renaming keeps them; `expectNoTrace` with the test address, user agent and referrer path after a click, and after a `recordClick` that throws for invalid fields (the error log line holds field names only) | Lint fixture rows of this issue |
| 2 Redirect with click recording | `classify` over the table above; `createClickWriter`: 4 at once, the fifth waits, the 1,001st is dropped, one `click.dropped` per minute with the count (fake timers), `drain` refuses new jobs and drops the rest after its timeout, a failing job logs `click.failed` and the next job runs; `measureLatency` percentile maths on a fixed sample | `GET` 302 with `expectRedirect` and the URL's `href` (`https://example.test/€` gives `/%E2%82%AC`); `Abc` and `abc` two targets; `/abc/` and `/abc?x=1`; `click_count` +1 after `GET` (after `clicksIdle()`), unchanged after `HEAD` and for an unknown keyword; no credential, a cookie and a key give the same answer and no cookie; `PUBLIC_URL` `https` with a plain request; `remoteAddress` `10.1.2.3` and `X-Forwarded-For: 81.2.69.160` from a peer outside `TRUST_PROXY` gives no country, from a listed peer gives `GB`; `CF-IPCountry: JP` has no effect; a failing `recordClick` still gives the 302, nothing written, one `click.failed` with keyword and link id and no address, user agent or URL; a lookup that never answers gives the 503 within the 50 ms test limit; the database stopped (a pool on a closed port) gives 503; `/api/v1/session` with `GET` still answers the API's 405, and `/api/v1/nope` its Problem 404; the captured log after a redirect and after `/https://secret.example/x?token=abc` holds none of `secret.example`, `token`, the address or the user agent; a link with clicks deleted drops `getLinkTotals().clicks`; malformed (`X-Forwarded-For: not-an-ip` from a trusted peer, a zone id) and unknown client addresses still redirect with a `null` country; the eleventh click in a minute of one address on one link redirects and is not recorded, while another address and another link are; a full queue drops without calling `deriveClickFields` (a counting stub); `redirect.lookupSlow` once for several slow lookups in a minute; ten lookups held by `pg_sleep(10)` through the real pool are cancelled by the 5-second `statement_timeout`, and a lookup afterwards answers in time (the pool recovered); `runMigrations` still applies a migration whose statement sleeps 6 s (the `SET LOCAL` override) | E2E `redirect.spec.ts` (first part) and `latency.spec.ts`, the counters flow addition |
| 3 Country database | `verifyCountryFile`: right checksum and probe pass; wrong checksum, a gzip that is not an MMDB, and a probe answering another country fail with a message naming the cause and write no file; `toThirdParty` plus the pin gives the DB-IP entry with `date`; `country-db.json` schema | `openCountryDb` on a missing path logs one warning and answers `null`; on a garbage file logs one error; a click with the probe address and the fixture recorded with its country; `fetch-country-db.ts` against a local stub server (`127.0.0.1`) serving the gzipped fixture, with the right and a wrong checksum | Component: About shows the geolocation section with the month, and the missing text without it. CI build job: `docker run … node --input-type=module -e` opens `/app/dist/country.mmdb` with the image's `maxmind` and resolves the pinned probe to its country; the image's `third-party.json` holds the DB-IP entry |
| 4 Retention and historical days | — | `runRetention` with events at cut-off − 1 ms, cut-off and cut-off + 1 ms deletes only the first; 25,000 old events deleted in three batches (a statement counter) with the count logged once at `info`; `click_daily` and `click_count` unchanged; retention 0 deletes nothing; a second run deletes 0; an aborted signal stops between batches; `recordHistoricalDays` adds to an existing day and creates new ones, raises the total once by the sum, merges two entries of one day, refuses `2026-02-30` and a count of 0 before any query, writes nothing on a forced failure or with a rolled-back `tx`, answers `false` for a deleted link; a live click and an imported count of one day add up | — |
| 5 Scheduler | `runCli(['migrate'], deps)` and any other argument answer the usage and 2 without calling `serve`, so no command but `serve` reaches the scheduler step (M5's commands inherit this: they run steps 1 to 3 only, a requirement recorded for M5); with fake timers: first runs at 60 s and 120 s, then every 24 h; a run still going at the next tick is skipped with `scheduler.taskOverlap`; a throwing task logs `scheduler.taskFailed` with its name and the other task still runs; `stop` clears the timers, aborts the signal and resolves within its timeout although a task never ends; timers are `unref`'d; duplicate names and `registerTask` after `start` throw; `runStartup` order still ends with `scheduler` | The `session-purge` task on PostgreSQL removes an expired session and logs `sessions.purged`; the `click-retention` task built by `createTasks` deletes an old event; `serve` with a fake app stops on `SIGTERM` with `app.close()` and `scheduler.stop()` started together and the pool closed after both (the M1 start-and-stop test extended) | — |
| 6 Root and fixed answers | `robots.txt` body | `/` 302 to `/admin` and, with `HOME_URL`, to it; `/robots.txt` and `/robots.txt?x=1` 200 with headers; `/favicon.ico` and `/favicon.ico?v=2` 200 with the icon of a temporary `webRoot` and a one-day cache; with a stopped database `/robots.txt`, `/favicon.ico` and `/healthz` still answer; both answers are the same with `PUBLIC_URL` `https://sho.rt` and `http://localhost:3000`; a reserved word (`/Admin`, `/API`, `/setup`, `/robots.TXT`) and a dotted name never call the injected `findByKeyword` (call counter); every module registered: `/admin/`, `/api/v1/site`, `/assets/x` and `/healthz` answer their own module | E2E `redirect.spec.ts`: robots and favicon |
| 7 404 and 503 pages | `renderUnavailablePage` escapes the id; the 404 string holds no request id and no `{` | Each 404 class (`/missing`, `/a%20b`, 101 characters, `/.env`, `/mailto:x@y.z`, `/setup`, `/Admin`, `/API/x`, `/assets/x`, `/healthz/x`, `/%zz`, `POST /abc`) gives `expectNotFoundPage`, without a lookup for the reserved, slashed and malformed ones (call counter); `/api/v1/%zz` stays the Problem 400; the 503 page with the database stopped shows the id of the `X-Request-Id` header and of the log line; a thrown plain `Error` on a public path gives operations' 500 page, not the 503 page; operations' handler renders `pages` (a test passes stub pages) | E2E: an unknown short URL shows "Link not found" and its link leads to `/admin` (setup done, so the link list after sign-in); the M1 foundation spec's 404 assertion now expects the designed page and the request id only in the header |
| 8 Figures and admin endpoints | `parseStatsQuery` for every rule, the defaults, 366 days passing and 367 failing, 156 and 157 weeks, 120 and 121 months; `buildSeries`: zero fill, Monday weeks cut at both ends, months cut, one point, a range before creation; `bestDay` ties; averages and `null` at age 0; top 20 with `other`; `countryName('DE')`, `countryName('XK')`, an unknown code; `flagEmoji` | Both endpoints with seeded events and days in `Europe/Berlin`: series, summary, `last24Hours` at a fixed clock, countries with `unknown`, referrers with `direct` and `referred`, 22 hosts giving 20 items and `other`; `breakdownFrom` with retention 180 and 0; `GET /stats` totals equal `GET /links`' `summary`; a link without clicks gives zeros and `bestDay` `null`; `from` after `to`, `to` tomorrow, `granularity=hour`, `from=2026-02-30`, an unknown parameter 400; 404; `EXPLAIN` (after `ANALYZE`, `enable_seqscan` off) of the per-link breakdown uses `click_events_link_occurred_idx`, of the overall one `click_events_occurred_at_idx`, of the overall series `click_daily_day_idx`; the read transaction sets `statement_timeout`; no table changes; the JSON of every answer holds none of the client addresses used to make the clicks; a third call while two reads are held open (a slow stub query) waits and gets 503 with `Retry-After: 5` after 1 s, while a redirect issued meanwhile still answers its 302 in time; matrix rows | Contract and OpenAPI for both routes; e2e counters flow compares `GET /stats` with the link list |
| 9 Public endpoint | The key-set check helper | 200 with exactly the public members; `PUBLIC_STATS=false`, `abc+all`, a reserved word and an unknown keyword 404 with one text; 400 on a bad range; 120 calls pass and the 121st is 429 from one address while another address passes; no table changes and no outbound connection; the title shown is the stored one or `null`; the order of checks (`?nope=1` with `PUBLIC_STATS=false` is 400, `?to=bad` with `PUBLIC_STATS=false` is 404); a second identical call within 60 s runs no query (statement counter) and one with another range does; the cache keeps at most 500 answers | Contract; matrix row |
| 10 `+` route and prefix | `classify` of the `+` and prefix rows; the call passes `request.url` with its query | `/abc+`, `/abc+/`, `/abc%2B` 200 with the shell of a temporary `webRoot`, `no-store` and `noindex`; `PUBLIC_STATS=false` and `/missing+` give the same bytes and status as `/missing`; `/abc+all` 404; the header sets of `/abc+` with `PUBLIC_STATS=false` and of `/missing` are equal apart from `X-Request-Id` and `Date`; `/https://example.com/x?a=1&b=2` 302 to `PUBLIC_URL/admin/new?url=https%3A%2F%2Fexample.com%2Fx%3Fa%3D1%26b%3D2` with the redirect headers; `/mailto:a@b.c` and `/https:` 404; the `links` row count is unchanged; `HEAD /abc+` changes no count; CSP holds `frame-ancestors 'none'` on `/abc`, `/abc+` and `/robots.txt` | E2E: `/abc+` in a fresh context without a session loads the placeholder heading; the Tools card's typed example reaches quick shorten pre-filled. CI build job: the Caddy log check's prefix request leaves no target in the log |
| 11 Public page | `ranges.ts`: each preset for a fixed today, All time granularity steps, the 120-month cap, disabled granularities, auto-selection order; `statsState` round trip; fragment rules | — | Component: tabs by keyboard; an unknown fragment rewritten; a stored URL not matching `^https?://` renders as text; a chart's table holds the same numbers; Unknown left out of the donut and listed; empty texts; a title `<script>` renders as text; the Unicode host line. Playwright flows below with the accessibility check |
| 12 Admin panel | Best-day highlight; the summary text ("about N days ago" only above one day) | — | Component: the panel registers through `panels.tsx` and renders in `#stats`; a 400 on `query.from` shown under From with no chart; `#stats` left alone, `#stat_tab_x` rewritten; dates and hours shown in the site time zone of `GET /site` (`Europe/Berlin` in the test), not the browser's. Playwright flows below with the accessibility check |

**Browser flows** (Playwright on the image, CI `e2e` job, a fresh database each run).
- **Users, keys and addresses.** The `auth` project provisions three more spec users with one key each, as M3 does (re-authentication counted and refunded): `redirect`, `stats-public`, `stats-admin`. New address ranges: 13 redirect, 14 public statistics, 15 admin statistics, 16 latency (`runAddress(n)`). Clicks are made with Playwright's `request` context, `maxRedirects: 0`, and an `X-Forwarded-For` from the spec's range (the CI `.env` trusts `172.16.0.0/12`, the bridge the tests come through).
- **Fresh data per test.** Each test seeds its own links in `beforeAll` with the spec's key (tokens in keywords, `.test` URLs, titles given) and reads only those links' figures. Clicks are asynchronous, so a test waits with `expect.poll` on `GET /api/v1/links/:id` until `clickCount` reaches the number sent. Day-specific assertions take the day from the answer's `range.to`, so a run across midnight UTC does not fail.
- **Public budget.** The public page makes up to three public calls per load (`/site`, the 30-day figures, and the 12-month figures when auto-selection needs them); each public test uses its own address from range 14, far below 120 per minute. The 60-second cache means a test that adds clicks after a first view reads the figures of a new range, or waits; the tests click first and view afterwards.
- **Serial work.** The counters additions run in the `links-serial` project, after every spec that creates links or clicks. `latency.spec.ts` runs in its own `latency` project with `dependencies: ['links-serial']` and `fullyParallel: false`, so it starts only after the counters spec has finished and never shares the server with another spec; the `chromium` project's `testIgnore` gains it. The config row of each project says so in a comment.
- **Accessibility.** `@axe-core/playwright` with the M2 tags on the public page (each tab), the admin panel (each tab) and the 404 page, no violation.

The flows:
1. **Redirect** (`redirect.spec.ts`, issues 2, 6, 7, 10):
   - a link answers 302 with the redirect headers; `HEAD` the same; `clickCount` +1 after the `GET` only;
   - a link to `https://example.test/€uro` and one to `https://例え.テスト/` answer `Location` `https://example.test/%E2%82%ACuro` and `https://xn--r8jz45g.xn--zckzah/`;
   - `/robots.txt` and `/favicon.ico` answer;
   - an unknown short URL opened in the browser shows "Link not found"; its link leads on to the admin app;
   - `/<keyword>+` in a context without a session loads the public statistics page (from issue 11, its heading);
   - signed in as the spec user, `/https://example.test/<token>?a=1&b=2` lands on quick shorten with the URL field holding the whole target; nothing is created by opening it;
   - `/mailto:a@b.c` shows the 404 page.
2. **Public page** (`public-stats.spec.ts`, issue 11):
   - a link with 5 clicks from the probe address and 3 from other addresses: the header shows title, short URL and long URL; Total clicks 8; the page opened on "Last 24 hours" by auto-selection; switching to 30 days shows the daily chart and "Show as table" lists 30 rows;
   - Traffic location: the probe country with 5 and Unknown with 3 in the list; the donut has one named slice;
   - `#stat_tab_locations` opens that tab; `#nope` opens Traffic statistics and the address shows `#stat_tab_traffic`; the tabs work with the arrow keys;
   - Share: Copy shows "Copied!"; the statistics URL ends in `+`; the Twitter and Facebook links are plain anchors;
   - a link without clicks shows "No traffic yet. Get some clicks first!" and "No country data.";
   - a link created today with clicks, on 30 days, shows 30 points and "Show as table" lists 30 rows, 29 of them 0;
   - the network log of the page holds only requests to the own origin; the footer shows "IP geolocation by DB-IP" linking to `https://db-ip.com`;
   - the page has no input except the share fields and no Traffic sources tab;
   - with JavaScript disabled the notice shows;
   - `HEAD` on `/<keyword>` and `/<keyword>+` leaves the click count unchanged;
   - accessibility check of each tab.
3. **Admin panel** (`link-stats.spec.ts`, issue 12):
   - from the link list, Stats opens the detail page with the panel on 30 days and Day; changing to 12 months and Month updates the address and the chart;
   - a custom range from 2020-01-01 to today with Day shows the server's message under From and no chart;
   - Traffic sources: clicks with `Referer: https://news.example.test/a` and without show the host and Direct; a link with only direct clicks shows its direct figure;
   - the best day is highlighted in the table;
   - `#stat_tab_sources` opens that tab; the link "View statistics" (`#stats`) still scrolls to the section;
   - the panel has no form control that edits the link;
   - signed out, `/admin/links/<id>#stat_tab_traffic` goes to Login and back;
   - the "Public statistics page" link opens `/<keyword>+`;
   - the tabs work with the arrow keys and Enter;
   - `/admin/links/999999999#stat_tab_traffic` shows the detail page's "Link not found" and no panel;
   - the created date and the hourly labels are in the site time zone (the CI stack uses `UTC`; the browser context runs with `timezoneId: 'America/New_York'`, so a browser-zone bug shows);
   - accessibility check of each tab.
4. **Counters** (`links-counters.spec.ts`, `links-serial`): after clicks through redirects, the header's overall clicks equal `GET /api/v1/stats`' `totalClicks` and the list's `summary.allClicks`; deleting a link with clicks lowers both by its count.
5. **Latency** (`latency.spec.ts`, `latency` project): creates one link, calls `measureLatency({ baseUrl, keyword, ratePerSecond: 50, durationSeconds: 20, maxInFlight: 20, forwardedFor: (i) => runAddress(16, i) })` from `scripts/latency.ts` (each request from its own address, so the per-address click cap does not apply), expects the client-side p95 below 50 ms, reads the request lines of the run from `docker compose logs` (302 lines with `route: null` in the run's time window) and expects their `durationMs` p95 below 25 ms, and, after `expect.poll`, the link's `clickCount` equal to the number of `GET`s sent (no drop at that rate). The server-side figure is the target of [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md) at the server; holding it to half the target on the CI runner leaves room for the slower reference machine, where M5 runs the same script against the 50 ms target.

### Build order

| Order | Issue | Depends on | Can run with | Notes |
|---|---|---|---|---|
| 1 | #22 Click data model, deriveClickFields and recordClick | M3 | — | Migration 0004; `stats` module with `createStats`, an empty feature, `fields.ts`, `country-db.ts`, `record.ts`; `src/shared/days.ts` (moves `dayStart`), `src/shared/stats.ts`; test helpers and the fixture writer; adds `bowser`, `isbot`, `maxmind`; lint patterns |
| 2 | #28 Redirect route with click recording | 1 | 3 | `redirect` module (classify for keywords, handler, click writer with the per-address cap, bare 404 page); `publicPaths` in operations; the pool's `statement_timeout` and the migration override; `AppOptions.redirect`; `scripts/latency.ts`, its spec and the `latency` project; e2e users; README "Abuse" |
| 3 | #49 Bundled DB-IP country database | 1 | 2 | Dockerfile stage, `scripts/country-db.json`, `fetch-country-db.ts`, `country-file.ts`, third-party entry, About section, CI image check |
| 4 | #23 Retention task and historical days | 1 | 6 | `retention.ts`, `recordHistoricalDays` |
| 5 | #24 In-process scheduler | 4 | 7 | `scheduler.ts`, the startup step, `createTasks`, shutdown order |
| 6 | #56 Root, fixed answers and reserved paths | 2 | 4 | `fixed.ts`, `appFiles`, `registerRootRedirect` removed, the favicon |
| 7 | #57 404 page and 503 page | 2; merges after 6 | 5 | `pages.ts`, `ErrorPages` in operations, the 404 page for malformed encodings in `frameworkErrors`; updates the M1 foundation e2e assertion on the 404 page (request id only in the header) |
| 8 | #50 Figure queries and admin endpoints | 1 | 10 | `query.ts`, `series.ts`, `figures.ts` with the read gate, `routes/admin.ts`, `countries.ts`; matrix rows |
| 9 | #51 Public statistics endpoint | 8 | — | `routes/public.ts`, `getPublicLinkStats`, the 60-second cache; matrix row |
| 10 | #58 Public statistics route and prefix shortening | 7 | 8 | `+` and prefix classes, `main.tsx` roots with the placeholder, `frame-ancestors` everywhere, `noscript`, the Caddyfile log rule |
| 11 | #52 Public statistics page with chart components | 9, 10 | — | Adds `@mantine/charts` and `recharts`; the page, charts, `ranges.ts`, `statsState.ts` |
| 12 | #53 Admin statistics panel | 8, 11 | — | `LinkStatsPanel`, `SourcesTab`, the `panels.tsx` entry |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The parallel pairs are (2, 3), (4, 6), (5, 7) and (8, 10):
- In (2, 3), issue 2 works in `redirect/`, `operations/http/` and `app.ts`, issue 3 in the Dockerfile, `scripts/`, `stats/country-*.ts` and the About page; both add catalogue keys and README sections.
- In (4, 6), `stats/` against `redirect/` and `links/admin-static.ts`.
- In (5, 7), both touch `operations/index.ts` (one export line each) and the catalogue. Issue 7 merges after issue 6, because both edit `redirect/feature.ts`.
- In (8, 10), issue 8 adds one `register` line to `stats/feature.ts`, issue 10 edits `redirect/classify.ts`, `main.tsx` and `security-headers.ts`; issue 9 follows 8 and may overlap the end of 10.

**Small departures recorded in issue 8.**
- `parseStatsQuery(raw, { today })` takes no `timeZone`: the caller computes today with `dayOf` once per request and passes the same `now` and request id to `getLinkStats` and `getOverallStats` (a third argument `{ now, requestId }`), so the query and the figures agree on today.
- `StatsDeps.inReadTransaction` and `readLimitMs` are test seams that runs inside every statistics read after its settings are made, as `ListDeps.inTransaction` does for the link list.
- The best day is the first row of the SQL (`ORDER BY n DESC, day ASC LIMIT 1`), so `series.ts` holds no `bestDay` function; series, 7d/30d and best day use one SQL form for one link and for all links.
- `isStatementTimeout` (SQLSTATE 57014) lives in operations and serves links and stats.

## Decisions

1. **One click path for every source.** `deriveClickFields` and `recordClick` live in stats and are bound by `createStats`; the redirect and the importer call the same object, so live and imported clicks are reduced and written by the same code ([ADR 0008](../adr/0008-privacy-friendly-analytics.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)). The link row is updated first in the click transaction, so a click on a deleted link writes nothing.
2. **The public paths are the not-found path.** Operations' root not-found handler hands every `GET` and `HEAD` outside `/admin` and `/api/` to redirect, instead of a `GET /*` route that would capture the API's 404 and 405 answers. The fixed paths are real routes ([ADR 0007](../adr/0007-redirect-and-click-recording.md)). The request log keeps `route: null` for these, never the path ([ADR 0013](../adr/0013-logging-and-health.md)).
3. **Raw classification with the shared keyword rule.** Paths are classified as received, without percent-decoding; the keyword candidate must pass `checkKeyword`, so reserved words and malformed names never reach the database and one rule decides what a keyword is.
4. **302, no-store, noindex, ASCII.** `Location` is `new URL(url).href`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, no body; `HEAD` the same without a click ([ADR 0007](../adr/0007-redirect-and-click-recording.md), M3's recorded requirement).
5. **Bounded click writing and a lookup limit.** At most 4 click transactions at once, 1,000 waiting, overflow dropped and counted, failures logged and not retried, a 2-second drain on shutdown, at most 10 recorded clicks per minute per address and link, a 3-second limit on the lookup, a 5-second `statement_timeout` on every pool connection, and a gate of 2 statistics reads with a 60-second cache of public answers; recorded in [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md), which supersedes ADR 0007 and is accepted with this design.
6. **One 404 page without the request id.** The page holds nothing of the request, so an unknown keyword, a hidden `+` page and every other 404 give the same bytes; the id stays in `X-Request-Id`. The 503 page shows the id, because it is a fault an operator may need to trace. Every HTML error page is `no-store`.
7. **The `+` page is the admin app's shell with a second root.** `main.tsx` chooses the admin root or the public statistics root by path and loads each lazily ([ADR 0009](../adr/0009-admin-interface.md), [ADR 0020](../adr/0020-packaging-admin-app-and-country-database.md)); the shell is sent with `no-store` and `noindex`, only for an existing link while `PUBLIC_STATS` is true.
8. **`frame-ancestors 'none'` on every response.** One rule instead of a path list: no page of Shortforge needs to be framed, the public page included ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).
9. **Bots are counted and marked.** `isbot` gives the device `bot`; nothing is filtered, and `HEAD` is never counted ([ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md), stats rule "Bots").
10. **Breakdown shape.** Each breakdown answers its top 20 as `items` and the rest as numbers (`other`, `unknown`, `direct`, `referred`), so no real value collides with a label and the charts and tables need no sentinel.
11. **Time zones in TypeScript.** Days and hours are cut with `Intl` in `src/shared/days.ts` (`dayOf`, `dayStart`, `hourStart`), and PostgreSQL receives dates and instants only, as M3 decided; the server and the admin app compute today and the presets with the same functions ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)).
12. **Figures from bounded reads.** Series, sums and best day from `click_daily`; the last 24 hours and breakdowns from `click_events` in a window, through `(link_id, occurred_at)` or `(occurred_at)`; one read-only repeatable-read transaction with a 5-second statement timeout per answer; totals from `click_count` and `getLinkTotals()`.
13. **The country file has a fixed place.** `dist/country.mmdb` in the image, no environment variable, so the configuration keeps its eleven names ([ADR 0010](../adr/0010-container-deployment-and-configuration.md)); a missing file is a warning, not a failure.
14. **The country database pin.** `scripts/country-db.json` holds the month, URL, SHA-256 of the `.gz` and a probe address with its expected country; the Dockerfile's `country` stage (from `deps`, so it is cached apart from source changes) downloads, checks, unpacks and probes, and the runtime copies only the `.mmdb` ([ADR 0020](../adr/0020-packaging-admin-app-and-country-database.md)). The attribution and month reach the About screen through `third-party.json`, and the public page footer carries the attribution as a static line.
15. **A tiny MMDB writer for tests.** Tests never download ([ADR 0020](../adr/0020-packaging-admin-app-and-country-database.md)), and committing a binary fixture hides what it holds. A test helper of about 150 lines writes the few networks the tests need, and its own test reads the result with the real `maxmind` reader, so no writer package is added for one fixture.
16. **The scheduler.** Positional `registerTask(name, everyMs, firstDelayMs, run)`, start-to-start periods, no overlap, `unref`'d timers, abort and a 2-second wait on stop, one process assumed; retention 60 s and the session purge 120 s after start, then every 24 hours ([ADR 0002](../adr/0002-single-application-and-database.md), [ADR 0008](../adr/0008-privacy-friendly-analytics.md)). Retention deletes in committed batches of 10,000. On shutdown the scheduler stops alongside `app.close()`, and the pool closes after both, within about 7 s in the worst case.
17. **The `noscript` text lives in `index.html`.** It must show without a script, so it is the one text outside the catalogue; it applies to the admin app too, which also needs JavaScript ([ADR 0009](../adr/0009-admin-interface.md)).
18. **Presets send no end date.** The public page and the panel let the server choose today for presets, so the browser clock cannot produce "after today"; custom ranges (admin only) send both dates and show the server's message.
19. **Latency check without a load-test package.** `scripts/latency.ts` sends `GET`s at a fixed rate with Node's `fetch` (`redirect: 'manual'`), computes the p95 and the number sent, gives each request its own `X-Forwarded-For` when asked, and is used by the CI e2e job (with the server-side p95 from the request log held below 25 ms) and, in M5, on the reference machine ([ADR 0007](../adr/0007-redirect-and-click-recording.md), [ADR 0024](../adr/0024-ci-checks.md)). It also checks that every click was recorded.
20. **`robots.txt` disallows `/admin/` and `/api/`.** With the trailing slash, so keywords such as `apiary` or `administration` are not blocked by prefix matching; within the intent of [ADR 0007](../adr/0007-redirect-and-click-recording.md).
21. **Favicon from the built app.** `src/web/public/favicon.ico` is copied by Vite and served at `/favicon.ico` through `appFiles` with a one-day cache, so the icon exists once and no database is needed.
22. **Statistics never write.** No statistics route writes a row or fetches a title; a link without a title shows its URL ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).
23. **E2E isolation.** One user, key and address range per new spec; clicks through the request context with `X-Forwarded-For`; `expect.poll` for asynchronous clicks; day assertions from the answer's own `range.to`; totals in the serial project, latency in its own project after it.
24. **Fixed browser and OS names.** Only names from `BROWSERS` and `OPERATING_SYSTEMS` are stored, anything else is `Other`, so no free text of a user agent reaches the database; IP-literal referrers are counted as direct and never stored ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)).
25. **One 404 for everything public.** Malformed percent-encodings and reserved or slashed paths outside `/api/` get the same 404 page as an unknown keyword, with the same headers apart from `X-Request-Id` and `Date` ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).
26. **The overall best-day query is accepted unbounded**, because `click_daily` holds one narrow row per link and active day, and the statement timeout and the read gate bound it.

## Open questions

None. Every choice the ADRs left open is settled above on its recommendation; the one new system decision, the bounded click writer and the lookup limit, is recorded in [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md).
