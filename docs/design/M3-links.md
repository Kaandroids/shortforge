---
milestone: M3
status: accepted
date: 2026-12-14
---
# Links: technical design

## Scope

M3 lets a signed-in user, or a program with an API key, create, find, edit and delete short links, and gives the admin interface its link screens ([ADR 0019](../adr/0019-build-order.md)). It builds on [M1-foundation.md](M1-foundation.md) and [M2-accounts-and-setup.md](M2-accounts-and-setup.md) and uses their interfaces unchanged unless this document says otherwise: the route rules and `registerFeature`, the `auth` and `limit` route options, `identify`, `requireAuth`, `checkOrigin`, the Problem helpers and `prefixFields`, the pagination schemas, `audit()`, the migration runner, the screen registry, the API client, the string catalogue and its lint rule, the contract helper `expectContract`, the authentication matrix and the e2e set-up with the admin's stored session.

It covers eight issues. They are numbered here in dependency order, and the rest of the document refers to them as "issue 1" to "issue 8":

1. **#21 Link data model, rules and createLink.**
2. **#39 Guarded title fetching.**
3. **#40 Link endpoints: create, read, edit, delete, expand.**
4. **#41 Link list endpoint: search, filters, sort, paging and totals.**
5. **#42 Link list screen with delete confirmation.**
6. **#43 Create and edit dialogs.**
7. **#44 Link detail page with share box and statistics slot.**
8. **#45 Quick shorten, prefix shortening and the bookmarklet tools page.**

**Out of scope** (later milestones):
- the `click_events` and `click_daily` tables and their cascade from `links` (M4, stats). M3 deletes in one transaction and tests the link row; the cascade and "a rename keeps the history" assertions are added with the stats tables and are listed in that issue's criteria;
- the redirect route that calls `findByKeyword` and `resolvePrefixShorten` and answers the 302 for `/https://…` (M4, redirect). M3 delivers and unit-tests both functions and the page they lead to;
- the statistics panel on the link detail page (M4); M3 ships the empty slot and its registration point;
- the importer, the only caller of `createLink` with `tx`, `createdAt`, `createdBy`, `clickCount`, `skipTitleFetch` and `audit: false` (M5); M3 builds and tests those options;
- QR codes, the title preview while typing and the manual theme switch (M6). M3 prepares the shared creation bucket the title preview will use.

**Screens.** M3 adds or changes six screens, each with a mockup in [`M3-screens/`](M3-screens/): the link list with the delete confirmation, the create dialog, the edit dialog, the link detail page, quick shorten and Tools (see "Screens" under Interfaces). The shell, Login, Setup, Users, Account and About are unchanged, except that the shell finds the active navigation entry through the screen registry.

### Requirements recorded for M4

The M3 decisions put these duties on the M4 redirect and stats issues; their designs repeat them:
- **ASCII `Location`.** The redirect sends `new URL(url).href` (punycode host, percent-encoded path) as `Location`, never the stored text, which may hold Unicode. An end-to-end test redirects a link whose path holds `€` and one whose host is a CJK domain.
- **Prefix shortening is never logged raw.** The redirect passes the raw request URL to `resolvePrefixShorten` and logs only the route pattern, as the M1 request log already does; no log line holds the path or the target.
- **Punycode next to Unicode.** The public statistics page shows a Unicode host together with its punycode form, as the link detail page does from M3 (see "Screens").
- **The statistics panel** registers through `src/web/links/panels.tsx`, without editing the detail page.

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and the M1 and M2 import rules. New and changed files only:

```
drizzle/
  0003_links.sql                    issue 1: links
package.json                        issue 2: entities; issue 5: @mantine/notifications
README.md                           issues 3 and 8: using links, the API, the bookmarklet, guessable short links
src/server/
  compose.ts                        issue 1: createLinks, links.feature in the feature list
  app.ts                            issue 1: imports the admin static functions from ./links/index.js
  admin-static.ts                   issue 1: moved to links/admin-static.ts, unchanged (M2 said M3 moves it)
  links/                            new module; owns links, the link routes, the guarded fetch
    index.ts                        public exports (below)
    schema.ts                       Drizzle table links; the only file that imports ../accounts/schema.js
    rules.ts                        the server side of the shared rules, LinkRefusal
    keywords.ts                     randomKeyword (crypto.randomInt), KEYWORD_ALPHABET
    lock.ts                         urlLockKey: the int4 advisory-lock key of a normalised URL
    own-host.ts                     ownAddresses: the addresses of PUBLIC_URL's host, cached 5 minutes
    days.ts                         dayStart: the UTC instant where a day begins in SITE_TIMEZONE (issue 4)
    create.ts                       createLink (the one creation path)
    edit.ts                         updateLink, deleteLink (issue 3)
    lookups.ts                      findByKeyword, findByUrl, getLinkById, incrementClickCount, isKeywordAvailable
    list.ts                         parseListQuery, listLinks, getLinkTotals, getLinksWithSameUrl (issue 4)
    body.ts                         toLinkBody: a record to the API's link object (shortUrl, createdBy)
    prefix.ts                       resolvePrefixShorten (issue 8)
    fetch-title/                    issue 2
      addresses.ts                  isPublicAddress: the address policy of ADR 0027
      resolve.ts                    resolveHost: dns.promises.Resolver, A and AAAA, timeout, cancel on abort
      fetch.ts                      createTitleFetcher: resolve once, pin, redirects, limits, 8 in flight
      html.ts                       charset detection, linear title extraction, entity decoding
    routes/links.ts                 POST /links, GET, PATCH, DELETE /links/:id, GET /links/expand (issue 3)
    routes/list.ts                  GET /links (issue 4)
    limits.ts                       LINK_CREATE_LIMIT (issue 3)
    feature.ts                      createLinks: the ApiFeature and the bound functions
    admin-static.ts                 issue 1: moved here
  accounts/
    index.ts                        issue 1: exports usernamesById
    users.ts                        issue 1: usernamesById
    db-errors.ts                    issue 3: moved to operations/database.ts
  operations/
    database.ts                     issue 1: DbTransaction type; issue 3: isUniqueViolation (moved from accounts)
    audit.ts                        issue 3: AUDIT_FIELDS gains urlChanged and titleChanged
  api/
    auth.ts                         issue 3: RouteLimit gains bucket
    rate-limit.ts                   issue 3: forRoute keeps one limiter per bucket and checks that entries agree
  test/
    links.ts                        issue 1: linksApp, createTestLink (test helpers)
src/shared/
  links.ts                          issue 1: rules, reserved words, normaliser, title cleaning, schemas
  format.ts                         issue 5: formatCount (browser locale)
  strings.ts                        new keys: links.*, web.links.*, web.linkDetail.*, web.quick.*, web.tools.*
src/web/
  main.tsx                          issue 5: Notifications provider and its styles
  app/screens.tsx                   ScreenDef gains section; new entries (issues 5, 7, 8)
  app/Shell.tsx                     issue 5: the active entry comes from matchPath over the registry
  app/App.tsx                       issue 8: "next" carries an encoded query
  app/notify.ts                     issue 5: notifySuccess, notifyError
  api/client.ts                     issue 5: fieldErrors() also drops the query. prefix
  api/queries.ts                    issue 5: useLinks, useLink, queryKeys.links
  links/
    LinksPage.tsx                   issue 5: the list (replaces the placeholder)
    listState.ts                    issue 5: URL query to list state and back, pure
    ListFilters.tsx, LinkTable.tsx, ListSummary.tsx       issue 5
    DeleteLinkDialog.tsx            issue 5
    OutboundLink.tsx                issue 5: an anchor only for ^https?://, with rel="noopener noreferrer"
    linkForm.ts                     issue 6: withScheme, body building, mapping of field errors
    CreateLinkDialog.tsx, EditLinkDialog.tsx, LinkResult.tsx    issue 6
    LinkDetailPage.tsx, ShareBox.tsx                            issue 7
    panels.tsx                      issue 7: the statistics slot's registration point
    QuickShortenPage.tsx            issue 8
    ToolsPage.tsx                   issue 8 (replaces the placeholder)
    bookmarklet.ts                  issue 8: bookmarkletCode(publicUrl), pure
e2e/
  auth.setup.ts                     issue 5: also provisions one user and one key per link spec
  links.ts                          issue 5: link users, seedLinks, the address groups
  global-teardown.ts                issue 5: removes test-results/.auth/
  links-list.spec.ts                issue 5
  links-dialogs.spec.ts             issue 6
  links-detail.spec.ts              issue 7
  links-quick.spec.ts               issue 8
  links-counters.spec.ts            issue 5; runs alone in the links-serial project
playwright.config.ts                issue 5: the links-serial project
eslint.config.js                    issue 1: linksModule pattern and the schema exception
```

**links** owns the `links` table, every link rule, `createLink` (the one creation path for the API, the quick-shorten form and the importer), the guarded title fetch, the link endpoints, `resolvePrefixShorten`, the admin static files and every link screen. Functions that only read or write take the `Db` (or a transaction) first, as in M2. The functions that need the configuration and the title fetcher (`createLink`, `updateLink`, `deleteLink`, `listLinks`) are bound once by `createLinks`, which `compose.ts` calls, so the importer in M5 receives the same bound object.

**accounts** gains one read-only export for links, `usernamesById(db, ids)`, which turns creator ids into usernames. The foreign key needs the `users` table object; only `links/schema.ts` imports it, straight from `accounts/schema.ts`, under a lint exception, so that drizzle-kit loads the two schema files and nothing else of the application (decision 4).

**operations** gains the `DbTransaction` type and takes over `isUniqueViolation` from accounts, so that links and accounts share it without importing each other. Its audit allow list gains `urlChanged` and `titleChanged`.

**api** gains one route-limit field, `bucket`, so that two routes can share one counter (decision 9). It still owns no table and no business route.

**shared** gains `links.ts`: the URL, keyword and title rules, the reserved words, the normaliser and the request and response schemas. Both the server and the admin forms use them ([ADR 0003](../adr/0003-stack.md)).

### New public exports

| Module | `index.ts` adds |
|---|---|
| `links` (new) | `createLinks`, `Links`, `LinksDeps`, `LinkRecord`, `LinkRefusal`, `RefusalCode`, `CreateLinkInput`, `CreateLinkContext`, `CreateLinkResult`, `findByKeyword`, `findByUrl`, `getLinkById`, `incrementClickCount`, `isKeywordAvailable`, `getLinkTotals`, `getLinksWithSameUrl`, `resolvePrefixShorten`, `shortUrlFor`, `TitleFetcher`; and, moved, `registerAdminStatic`, `registerRootRedirect`, `shellFallback`, `isShellPath` |
| `accounts` | `usernamesById` |
| `operations` | `DbTransaction`, `isUniqueViolation`; `AUDIT_FIELDS` gains two names |
| `api` | `RouteLimit.bucket` (a field of an exported type) |
| `src/shared` | `links.ts` |

### Import rules

The M2 table holds, with these additions:

| File | May import | Never imports |
|---|---|---|
| `src/server/links/**` | `src/shared`, its own files, `../operations/index.js`, `../api/index.js`, `../accounts/index.js`, `drizzle-orm`, `fastify`, `@fastify/static`, `entities`, `node:*` | deep paths of other modules (except below), `app.ts`, `cli.ts`, `src/server/test` |
| `src/server/links/schema.ts` | also `../accounts/schema.js`, and nothing of the application but schema files | — |
| `src/server/accounts/**`, `src/server/operations/**`, `src/server/api/**` | as in M2 | `links` (no cycle) |
| `src/server/app.ts`, `compose.ts` | also `./links/index.js` | deep module paths |

ESLint changes (issue 1):
- a `linksModule` pattern (`(^|/)links(/|$)(?!index\.js$)`) joins the `src/server/**` catch-all, so other modules reach links only through its `index.js`. The admin app keeps its folder `src/web/links`, which the server-only pattern does not touch;
- `accounts`, `operations` and `api` refuse `**/links` and `**/links/**`;
- one block for `src/server/links/schema.ts` alone allows `../accounts/schema.js`;
- the lint fixture test gains: a deep import into `links` from another module fails; `accounts` importing `links` fails; `links/create.ts` importing `../accounts/schema.js` fails while `links/schema.ts` passes; `src/web/links/x.tsx` importing `../api/client.js` passes.

### Dependencies added in M3

| Package | Kind | Reason |
|---|---|---|
| `entities` (BSD-2-Clause) | runtime | Decodes HTML character references in fetched titles with the full HTML5 table (issue 2). No dependencies of its own |
| `@mantine/notifications` (MIT), same version as `@mantine/core` | runtime | The notifications that the criteria of #42 and #43 name: errors stay until closed, success closes after 5 seconds (issue 5) |

No date-picker package is added: the date filters are native `type="date"` inputs, which give `YYYY-MM-DD` and are keyboard accessible (decision 18). No HTML parser, `iconv` or HTTP client is added: Node's `http`, `https`, `dns` and `TextDecoder` (full ICU in the official images) cover the title fetch.

## Diagram

```mermaid
flowchart LR
    browser([Admin app: list, dialogs, detail, quick shorten])
    bm([Bookmarklet on another site])
    script([Program with an API key])
    importer([importer, M5])
    redirect([redirect, M4])
    stats([stats, M4])
    hooks[api route hooks: identify, limits, link-create bucket, requireAuth, checkOrigin]
    routes[links routes: create, read, edit, delete, expand, list]
    create[createLink: rules, duplicate lookup, keyword, title, transaction]
    lookups[links lookups and totals]
    fetch[guarded title fetch: 8 in flight]
    dns{{DNS resolvers}}
    acc[accounts: usernamesById]
    web{{Target website, ports 80 and 443}}
    pg[(PostgreSQL: links)]
    log[(stdout: link.created, link.updated, link.deleted)]
    bm -- opens /admin/new?url=&title= --> browser
    browser --> hooks
    script --> hooks
    hooks --> routes
    routes --> create
    routes --> lookups
    routes --> acc
    importer --> create
    redirect --> lookups
    stats --> lookups
    create --> fetch
    fetch --> dns
    fetch --> web
    create --> pg
    lookups --> pg
    create --> log
    routes --> log
```

## Interfaces

### Composition

`compose.ts` builds links next to accounts; no module builds another:

```ts
const links = createLinks({ db: database.db, config });
return buildApp({
  …,
  features: [accounts.feature, links.feature, siteFeature({ … })],
});
```

```ts
export type TitleFetcher = (url: string) => Promise<string | null>;   // never throws
export interface LinksDeps {
  db: Db;
  config: Config;                     // publicUrl, allowDuplicateUrls, keywordLength, siteTimezone
  /** Default: the guarded fetchTitle (issue 2). Issue 1 ships a default that returns null. */
  fetchTitle?: TitleFetcher;
  /** Test seam: default randomKeyword from keywords.ts. */
  randomKeyword?: (length: number) => string;
  /** Test seam: default ownAddresses from own-host.ts. */
  ownAddresses?: () => Promise<readonly string[]>;
}
export interface Links {
  feature: ApiFeature;                // name 'links'
  createLink(input: CreateLinkInput, context: CreateLinkContext): Promise<CreateLinkResult>;
  updateLink(id: number, patch: LinkPatch, context: AuditContext): Promise<LinkRecord>;
  deleteLink(id: number, context: AuditContext): Promise<void>;
  listLinks(query: ListQuery): Promise<LinkList>;
  /** The guarded fetcher built once in createLinks (or the injected one); the title preview of M6 uses it. */
  fetchTitle: TitleFetcher;
}
export function createLinks(deps: LinksDeps): Links;
```

Issue 1 creates `feature.ts` with a routes plugin that registers nothing yet, and wires it into `compose.ts`, so that issues 3 and 4 each only add their own route file and one `register` line. Issue 1 also delivers `body.ts`, `linkSchema` and the test helpers `linksApp` and `createTestLink`, which every later server issue uses.

### Link rules (`src/shared/links.ts`, issue 1)

One module, used by `createLink`, `updateLink`, the routes and the admin forms. Every check refuses; nothing is rewritten, cut or cleaned except the title and the outer whitespace of the URL.

| Rule | Value | Refusal code, field |
|---|---|---|
| URL trimming | `String.prototype.trim()`. The trimmed string is stored in `url` exactly | — |
| URL length | 1 to 2,048 characters after trimming, counted in code points (as `char_length` counts) | `url_too_long`, `url`; empty is `url_invalid` |
| URL scheme | The trimmed URL must start with a scheme (`^[A-Za-z][A-Za-z0-9+.-]*:`). No scheme, or a scheme other than `http` or `https` (any case): refused | `url_scheme`, `url` |
| URL form | It must start with `http://` or `https://` (any case of the scheme), parse with the WHATWG `URL` parser, have a non-empty host, and contain no whitespace, no control character (`\p{Cc}`), no format character (`\p{Cf}`: the bidirectional controls U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069, zero-width characters U+200B to U+200D and U+2060 to U+2064, the soft hyphen U+00AD and U+FEFF) and no `\`, and a non-empty authority (`https:///path` is refused, because the parser would read it as `https://path/`). These are the inputs that the parser would silently change, or that a browser or a reader would see differently from the stored text | `url_invalid`, `url` |
| URL credentials | A URL whose authority holds a user name or password (anything before an `@` in the host part) is refused (decision 24) | `url_invalid`, `url`, message "Addresses with a user name or password are not accepted" |
| Short-URL loop | A URL whose host name, with every trailing dot removed, equals the host name of `PUBLIC_URL`, with either scheme and any port, is refused (decision 6). On the server, an IP-literal host equal to one of the addresses `PUBLIC_URL`'s host resolves to is refused too (`ownAddresses`, below) | `short_url_loop`, `url` |
| Keyword length | 1 to 100 characters | `keyword_invalid`, `keyword` |
| Reserved keyword | Checked before the characters, case-insensitively, on the plain word: `admin`, `api`, `assets`, `healthz`, `readyz`, `livez`, `metrics`, `static`, `robots.txt`, `favicon.ico`, `setup`, and anything starting with `.`. So `Admin`, `API`, `.well-known` and `robots.txt` are `keyword_reserved` | `keyword_reserved`, `keyword` |
| Keyword characters | `^[A-Za-z0-9_-]+$`, case-sensitive; `abc` and `ABC` are two links | `keyword_invalid`, `keyword` |
| Keyword given empty | `""` is refused (as before: an empty keyword after cleaning was refused); `null` or absent means "generate one". The admin forms leave an empty field out of the body | `keyword_invalid`, `keyword` |
| Taken keyword | The unique constraint decides | `keyword_taken`, `keyword` (409) |
| Title raw size | A caller's title above 4,000 code points is refused before any cleaning, so cleaning never works on large input | `title_too_long`, `title` |
| Title cleaning | `cleanTitle`: tags removed with the single linear pattern `/<[^<>]*>/g`; every control character (`\p{Cc}`) replaced by a space; every format character (`\p{Cf}`, bidirectional controls and zero-width characters included) removed; runs of whitespace collapsed to one space; trimmed. HTML character references are not decoded in a caller's title (`a &amp; b` stays as typed). `0` is an ordinary title | — |
| Title length | At most 1,000 code points after cleaning | `title_too_long`, `title` |
| Normalised URL | `<scheme>://<host><:port unless default><rest>` where scheme and host are the parser's (lower case, IDN in punycode, IPv6 in brackets) with one trailing dot of the host removed, the default port (80, 443) is dropped, and `<rest>` is the trimmed input from the first `/`, `?` or `#` after the authority, exactly as given; an empty rest is `/`. So `https://EXAMPLE.com:443/a`, `https://example.com./a` and `https://example.com/a` are equal, `/a` and `/a#x` are not, and `https://example.com` equals `https://example.com/` | — |
| Duplicate URL on edit | With duplicates off, another link with the same normalised URL | `url_taken`, `url` (409) |

```ts
export const RESERVED_KEYWORDS = ['admin', 'api', 'assets', 'healthz', 'readyz', 'livez', 'metrics', 'static',
  'robots.txt', 'favicon.ico', 'setup'] as const;
export type RefusalCode = 'url_scheme' | 'url_invalid' | 'url_too_long' | 'short_url_loop' | 'keyword_invalid'
  | 'keyword_reserved' | 'keyword_taken' | 'title_too_long' | 'url_taken';
export type UrlCheck = { ok: true; url: string; normalized: string; host: string } | { ok: false; code: RefusalCode; message: StringKey };
export function checkUrl(raw: string, publicUrl: string): UrlCheck;
export function checkKeyword(keyword: string): { ok: true } | { ok: false; code: RefusalCode; message: StringKey };
export function isReservedKeyword(keyword: string): boolean;
export function checkTitle(raw: string): { ok: true; title: string } | { ok: false; code: 'title_too_long'; message: StringKey };   // raw size, cleanTitle, length
export function cleanTitle(raw: string): string;                  // may be empty; linear
export function normalizeUrl(trimmedValidUrl: string): string;
```

The admin forms call `checkUrl` (with `publicUrl` from `GET /site`) and `checkKeyword` before sending, so the inline error and the server's error are the same text.

**Own addresses** (`own-host.ts`, server only). `ownAddresses()` resolves the host of `PUBLIC_URL` with `dns.promises.Resolver` (A and AAAA; the title fetch of issue 2 reuses it) and keeps the answer for 5 minutes; a failed resolution gives `[]` and is retried at the next call: the own-address checks then fail open, which is accepted (an installation whose own host name does not resolve cannot be reached through it either). `createLink` and `updateLink` refuse an IP-literal URL host found in it as `short_url_loop`, an IPv4-mapped IPv6 literal being compared as the IPv4 address it carries, and the title fetch refuses such addresses (see below). An IP literal of `PUBLIC_URL` itself is in the list without resolution.

**The refusal error.** `LinkRefusal extends ProblemError` (M2 decision 10: domain errors are `ProblemError`s with bare field names). It adds `readonly code: RefusalCode` and has slug `validation` (400), or `conflict` (409) for `keyword_taken` and `url_taken`, with `errors: [{ field, message }]`. Routes pass it through `prefixFields(error, 'body')`; the importer reads `code`. The 503 when no random keyword is found is a plain `problem.unavailable(t('links.noFreeKeyword'))`.

### Random keywords (`keywords.ts`, issue 1)

- `KEYWORD_ALPHABET` is `abcdefghijklmnopqrstuvwxyz0123456789`. `randomKeyword(length)` draws each character with `crypto.randomInt(36)`; it is the project's only random-string function for keywords ([ADR 0018](../adr/0018-random-generated-keywords.md)).
- The length is `config.keywordLength` (1 to 100, validated at startup by operations).
- A drawn keyword that is reserved (`setup` at length 5, `assets` at length 6) is drawn again, and that counts as an attempt.
- At most 10 attempts per creation, counting reserved draws and keywords already taken. After the tenth the call throws the 503 and nothing is stored.

### `createLink(input, context)` (issue 1)

```ts
export interface CreateLinkInput { url: string; keyword?: string | null; title?: string | null }
export interface CreateLinkContext {
  actor: AuditActor;                  // named in the audit event
  /** Stored in created_by. Default: actor.id when it is a user id (a UUID), else NULL (OPERATOR). */
  createdBy?: string | null;
  requestId?: string;
  tx?: DbTransaction;                 // every read and write runs in this transaction, the writes in a savepoint
  createdAt?: Date;                   // default now; updated_at gets the same value
  clickCount?: number;                // default 0; a whole number of 0 or more
  skipTitleFetch?: boolean;           // a missing title stays null instead of being fetched or set to the URL
  audit?: boolean;                    // default true; false writes no link.created
}
export interface LinkRecord {
  id: number; keyword: string; url: string; title: string | null;
  clickCount: number; createdAt: Date; updatedAt: Date; createdBy: string | null;   // a user id
}
export interface CreateLinkResult { outcome: 'created' | 'existing'; link: LinkRecord }
```

`q` below is `context.tx` when given, else the `Db`: with a caller's transaction, every read of `createLink` runs in it. In order:
1. **Rules.** `checkUrl`, then the own-address check for an IP-literal host, then `checkKeyword` when a keyword is given, then `checkTitle`. The first failure throws its `LinkRefusal`; nothing has been written.
2. **Existing URL** (duplicates off). One lookup on `q`, outside the link transaction: the oldest link with the same `url_normalized`. If found, answer `{ outcome: 'existing', link }` at once. The keyword and title of the request are ignored, no title is fetched and no event is written.
3. **Taken keyword.** When a keyword is given and a link already has it (on `q`), throw `keyword_taken`. This early check spares the title fetch; the constraint in step 5 remains the guarantee.
4. **Title.** If the cleaned title is empty (or none was given) and neither `skipTitleFetch` nor `tx` is set, call `fetchTitle(url)` now, after every check and before any transaction. Its result, or else the URL itself, becomes the title, cut to 1,000 code points (the most a title may hold; a URL can be 2,048). With `skipTitleFetch` a missing title stays `null`. With `tx` the caller's transaction is open, so nothing is fetched: the title becomes the URL, or `null` with `skipTitleFetch`.
5. **Transaction.** `db.transaction(…)`, or `context.tx.transaction(…)`, which drizzle runs as a savepoint so that a failure leaves the caller's transaction usable:
   - duplicates off: `SELECT pg_advisory_xact_lock(3, $key)`, where `$key` is the first four bytes of the SHA-256 of `url_normalized` read as a signed 32-bit integer (`urlLockKey`). Advisory-lock namespace 3 belongs to links, as 1 belongs to operations and 2 to accounts. Then the same lookup as step 2; a hit ends the transaction with `existing`;
   - `insert(links).values(…).onConflictDoNothing({ target: links.keyword }).returning()`. With a given keyword, no row returned means `keyword_taken`. With a generated keyword, no row means a collision: draw again, up to the 10 attempts. `ON CONFLICT` instead of catching the unique violation keeps the transaction usable between attempts;
   - `created_by` is `context.createdBy` if given, else `actor.id` when it is a UUID, else `NULL`; `created_at` and `updated_at` are `context.createdAt ?? new Date()`; `click_count` is `context.clickCount ?? 0`.
6. **Audit.** After the commit, unless `audit: false`: `audit('link.created', actor, { requestId, linkId, keyword })`. Never the URL or the title.
7. Answer `{ outcome: 'created', link }`.

Two concurrent creations of one URL with duplicates off are serialised by the lock: the first inserts, the second finds it and answers `existing`. Two concurrent random creations that draw the same keyword: the second insert waits for the first to commit, returns no row, and draws again. Any other database error propagates unchanged to the catch-all, which answers 500 with a request id and logs the error through the M1 serializers (no SQL, no message).

### `updateLink` and `deleteLink` (issue 3)

```ts
export interface LinkPatch { url?: string; keyword?: string; title?: string | null }
```

**`updateLink(id, patch, context)`**, in order:
1. Check each given field with the same rules (the own-address check included); `title: ""` and `title: null` both clear the title (stored as `NULL`; the screens then show the URL).
2. In one transaction: `SELECT … FROM links WHERE id = $1 FOR UPDATE`; none is `problem.notFound(t('links.notFound'))`.
3. Compare: a field equal to the stored value is not a change. A URL is changed when its trimmed string differs.
4. With a changed URL and duplicates off: the same advisory lock on the new `url_normalized`, then a lookup for another link with it; found is `url_taken` (409, field `url`). The row lock is always taken before the advisory lock, and creation takes only the advisory lock, so no two transactions wait on each other in a cycle.
5. Nothing changed: answer the stored link. No write, no `updated_at`, no event (an unchanged save succeeds).
6. Otherwise `UPDATE links SET <changed fields>, url_normalized, updated_at = greatest($now, created_at) WHERE id = $1 RETURNING *`, so a link imported with a future `created_at` still satisfies the check constraint. A unique violation of `links_keyword_unique` (found with `isUniqueViolation`) is `keyword_taken`. `click_count`, `created_at` and `created_by` are never written by an update. The `id` stays, so a rename keeps the click history ([ADR 0004](../adr/0004-data-model-integrity.md)).
7. After the commit: `audit('link.updated', actor, { requestId, linkId, keyword, previousKeyword, urlChanged, titleChanged })`, with `previousKeyword` only when the keyword changed and the two booleans always present. Never the URL or the title themselves.

**`deleteLink(id, context)`**: in one transaction, `DELETE FROM links WHERE id = $1 RETURNING id, keyword`. No row is `problem.notFound`. From M4 the foreign keys of `click_events` and `click_daily` remove their rows in the same statement. After the commit: `audit('link.deleted', actor, { requestId, linkId, keyword })`.

Every signed-in user and every key may edit and delete any link ([ADR 0005](../adr/0005-accounts-and-sessions.md): no roles). These actions do not ask for the current password: they are ordinary work, not account takeover risks, so `reauthenticate` and `holdCaller` are not used.

### Exported functions for other modules (issues 1, 4, 8)

```ts
export function findByKeyword(db: Db, keyword: string): Promise<{ id: number; url: string } | undefined>;
export function findByUrl(db: Db, url: string): Promise<{ id: number; keyword: string; createdAt: Date; createdBy: string | null }[]>;
export function getLinkById(db: Db, id: number): Promise<LinkRecord | undefined>;
export function incrementClickCount(tx: DbTransaction, linkId: number, by?: number): Promise<boolean>;
export function isKeywordAvailable(db: Db, keyword: string): Promise<'free' | 'taken' | 'reserved' | 'invalid'>;
export function getLinkTotals(db: Db | DbTransaction): Promise<{ links: number; clicks: number }>;   // issue 4
export function getLinksWithSameUrl(db: Db, linkId: number): Promise<{ id: number; keyword: string }[]>; // issue 4
export function resolvePrefixShorten(rawUrl: string): string | undefined;                              // issue 8
export function shortUrlFor(publicUrl: string, keyword: string): string;                               // `${publicUrl}/${keyword}`
```

| Function | Behaviour |
|---|---|
| `findByKeyword` | Exact and case-sensitive (`WHERE keyword = $1` on the unique index). A string that fails the keyword rule answers `undefined` without a query |
| `findByUrl` | Normalises the input with the rules; an invalid URL answers `[]`. Otherwise every link with that `url_normalized`, oldest first |
| `getLinkById` | The record or `undefined` |
| `incrementClickCount` | `UPDATE links SET click_count = click_count + $by WHERE id = $id` in the caller's transaction; `by` must be a whole number of 1 or more (else it throws a `TypeError`); answers whether a row was updated. The column stays written only here and by `createLink`'s `clickCount` |
| `isKeywordAvailable` | `invalid` for a keyword that fails the length or character rule, `reserved`, `taken` or `free`. The fourth answer serves the importer, which renames invalid keywords |
| `getLinkTotals` | `SELECT count(*), coalesce(sum(click_count), 0) FROM links`, one query, both numbers converted from `bigint` strings with `Number()`. The link list's `summary` and stats' `GET /api/v1/stats` both use it |
| `getLinksWithSameUrl` | The links whose `url_normalized` equals that of `linkId`, including itself, ordered by id; `[]` for an unknown id |
| `resolvePrefixShorten` | See "Quick shorten and prefix shortening" |

`DbTransaction` (operations) is `Parameters<Parameters<Db['transaction']>[0]>[0]`.

### Guarded title fetch (`fetch-title/`, issue 2)

[ADR 0012](../adr/0012-validation-errors-and-security-baseline.md) sets the rules; [ADR 0027](../adr/0027-title-fetch-address-policy-and-pinning.md) (accepted with this design) records the address policy, the resolver, the ports, the pinning and the bound on outbound load.

```ts
export interface TitleFetcherOptions {           // fetch.ts; not exported from index.ts
  resolve?: (host: string, signal: AbortSignal) => Promise<string[]>;   // default resolveHost (resolve.ts)
  isPublicAddress?: (address: string) => boolean;                       // default the policy of addresses.ts
  ownAddresses: () => Promise<readonly string[]>;                       // required: the site's addresses (own-host.ts)
  ports?: readonly number[];                     // test seam, default [80, 443]; lets a local server play a site
  timeoutMs?: number;                            // default 3000
  maxBytes?: number;                             // default 262144
  maxRedirects?: number;                         // default 3
  maxInFlight?: number;                          // default 8
}
export function createTitleFetcher(options?: TitleFetcherOptions): TitleFetcher;
// No exported instance: it needs PUBLIC_URL's addresses. createLinks builds one and exposes it as Links.fetchTitle.
```

The options are a test seam for unit and integration tests. No configuration reaches them: there is no environment variable, setting or proxy option for the fetch, and the config schema's key set is still the eleven names of M1.

**Resolver** (`resolveHost`). A `dns.promises.Resolver({ timeout: 1000, tries: 2 })` created per fetch, using the system's name servers. `resolve4(host)` and `resolve6(host)` run together; `ENODATA` and `ENOTFOUND` of one family give no records for it; both empty, or any other error, means no address. When the fetch's signal aborts, `resolver.cancel()` ends the queries. The resolver does not read `/etc/hosts`, so `localhost` and container names have no address here at all.

**Fetches in flight.** At most 8 fetches run at once in the process. A creation that finds 8 running does not fetch: its title is the URL (or `null` with `skipTitleFetch`). Together with the creation limit this bounds outbound load.

**One fetch, in order.** One `AbortSignal.timeout(3000)` covers every step, all redirects included.
1. **URL.** Parse the URL; only `http` and `https`, without credentials, on the effective port 80 or 443 go on (decision 7); anything else answers `null`. The host is taken from the parsed URL, with IPv6 brackets removed before `net.isIP`.
2. **Addresses.** An IP-literal host is its own address. A name is resolved once with `resolve`. No address, any address that `isPublicAddress` refuses, or any address in `ownAddresses()` answers `null`, and no connection is made.
3. **Pinned connection.** `http.request` or `https.request` built from the parsed parts (`protocol`, `hostname`, `port`, `path` = pathname and search, never the raw string), with `servername` the host name for TLS (so the certificate is checked and SNI sent for that name; omitted for an IP literal), `agent: false` (no pooled connection to another address), and a `lookup` function that answers the first checked address without asking DNS again. Node calls `lookup` with `{ all: true }` when it tries both families; the function answers that form too, with the checked address only. Headers: `User-Agent: Mozilla/5.0 (compatible; Shortforge)`, `Accept: text/html`, `Accept-Encoding: identity`; no cookie, no referrer, no credentials. Certificates are verified (the default). `maxHeaderSize` is 16 KB.
4. **Redirects.** A 301, 302, 303, 307 or 308 with a `Location` is resolved against the current URL, and the response is destroyed. The target goes through steps 1 to 3 again before any request is made to it. The fourth redirect aborts the fetch.
5. **Answer.** Only status 200 with the media type `text/html` (any case, parameters allowed) and no `Content-Encoding` other than `identity` is read; anything else answers `null`. Nothing is decompressed.
6. **Body.** Reading stops at 262,144 raw bytes (Node's parser stops at a declared `Content-Length`; the cap matters for close-delimited bodies, which have none); the socket is then destroyed and the bytes read so far are parsed.
7. **Charset.** The `charset` of `Content-Type`, else a byte-order mark, else `<meta charset>` or `<meta http-equiv="content-type" content="…charset=…">` within the first 1,024 bytes (scanned as Latin-1), else UTF-8. A `utf-16` label found in a `meta` element counts as UTF-8, as the HTML standard says. Decoded with `new TextDecoder(label)`; an unknown label falls back to UTF-8.
8. **Title, in linear time.** In the decoded text (tags compared case-insensitively, one `<` at a time): `indexOf('<title')`, then the next `>`, then `indexOf('</title', after)`; without a closing tag there is no title. The text between is cut to 4,096 code units, then its character references are decoded with `entities`' `decodeHTML`, then `cleanTitle`, then cut to 1,000 code points; empty answers `null`. No regular expression runs over the page.

Any error, timeout or refusal answers `null` and is logged at `debug` with only the reason (`refused-address`, `refused-port`, `busy`, `timeout`, `too-many-redirects`, `not-html`, `encoded`, `status`, `refused-url` for credentials or a scheme other than http and https, `error`) and, for an error, its `code`; never the URL, the host, an address or a message. A failed fetch never fails the link.

**Address policy** (`isPublicAddress`, `net.BlockList`). Default deny:
- **IPv4** is public unless it lies in `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.31.196.0/24`, `192.52.193.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `192.175.48.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` or `240.0.0.0/4` (which holds `255.255.255.255`).
- **IPv6** with a zone id (`%`) is refused. Embedded IPv4 is checked by the IPv4 rule: IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96` and 6to4 `2002::/16` (bits 16 to 47). IPv4-compatible `::/96` and Teredo `2001::/32` are refused outright. Everything else is public only inside `2000::/3`, and outside `2001::/23`, `2001:db8::/32`, `3fff::/20` and `5f00::/16`. That refuses `::`, `::1`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, `64:ff9b:1::/48` and `100::/64`.
- The text form is parsed by a small `ipv6Bytes` helper (expands `::`, accepts a dotted IPv4 tail), so `::ffff:127.0.0.1`, `::ffff:7f00:1` and `0:0:0:0:0:ffff:7f00:1` are the same address.
- A NAT64 gateway with a network-specific prefix inside `2000::/3` cannot be recognised from the address; ADR 0027 states this residual risk.

### Rate limit of link creation (issue 3)

```ts
// api/auth.ts
export interface RouteLimit {
  max: number;
  timeWindowMs: number;
  key?: 'caller' | 'address' | 'network' | ((request: FastifyRequest) => string | undefined);
  /** Routes whose entries name the same bucket share one counter. */
  bucket?: string;
}
```

- **Shared bucket** (`rate-limit.ts`, `forRoute`). An entry with `bucket` counts under the prefix `bucket:<name>:` instead of `route:<METHOD path>#<index>:`. `forRoute` keeps one limiter per `bucket:<name>`, with the entry it was created from; a later entry of the same bucket whose `max`, `timeWindowMs` or `key` differs (the key compared by identity, so a function key must be the same function) throws at registration. Routes therefore share a bucket by using the same constant. M3 has one user of the bucket, `POST /links`; the title preview of M6 uses `LINK_CREATE_LIMIT` too.
- **The creation limit** (`links/limits.ts`):

  ```ts
  export const LINK_CREATE_LIMIT = { max: 60, timeWindowMs: 60_000, key: 'caller', bucket: 'link-create' } as const satisfies RouteLimit;
  ```

  The `caller` route key is `user:<id>`, so a user's sessions and API keys share one bucket of 60 per minute; a request without a caller counts per address ([ADR 0011](../adr/0011-built-in-rate-limiting.md)). The limiter runs in `preValidation` after `identify` and before authentication failures, the Origin check and validation, so the 61st call in a minute gets 429 with `Retry-After` even with a body that breaks the rules, and stores nothing. There is no exemption and no allow list. The importer calls `createLink` directly and is not an HTTP caller.

### Link endpoints (issues 3 and 4)

All in the `links` feature, under `/api/v1`, JSON only, `auth: 'required'` (a session, with a matching `Origin` on `POST`, `PATCH` and `DELETE`, or a key). Every answer carries `Cache-Control: no-store` (the M1 scope hook). Dates are ISO 8601 UTC strings. Field errors are named `body.<name>`, `query.<name>` or `params.<name>`. The Errors column lists the cases specific to the route; 401, 413, 415 and the scope's 429s apply everywhere, and a session without the right `Origin` gets 403 "Origin not allowed" on every state-changing route.

| Method and path | Request | Success | Errors | Issue |
|---|---|---|---|---|
| `POST /links` | `{ url: string, keyword?: string \| null, title?: string \| null }`; route `limit: LINK_CREATE_LIMIT` | 201 `Link` (created); 200 `Link` (duplicates off and the URL exists) | 400 `body.url` (`url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop`), `body.keyword` (`keyword_invalid`, `keyword_reserved`), `body.title` (`title_too_long`); 409 `body.keyword` taken; 429 creation limit; 503 no free keyword | 3 |
| `GET /links` | query below | 200 `LinkPage` | 400 `query.<name>` | 4 |
| `GET /links/expand` | `shortUrl` or `keyword`, exactly one | 200 `Link` | 400 `query` (neither or both), `query.shortUrl` (not a short URL of this site), `query.keyword` (fails the keyword rule); 404 | 3 |
| `GET /links/:id` | `id`: `^[1-9][0-9]{0,14}$` | 200 `Link` | 400 `params.id`; 404 | 3 |
| `PATCH /links/:id` | `{ url?: string, keyword?: string, title?: string \| null }`, any subset, `{}` included | 200 `Link` as saved | 400 `params.id`, `body.*` as for creation; 404; 409 `body.keyword` taken or `body.url` (`url_taken`) | 3 |
| `DELETE /links/:id` | no body | 204 | 400 `params.id`; 404 | 3 |

- **Request schemas** (`src/shared/links.ts`) are `z.strictObject`s of plain strings: the lengths and forms are checked by the rules, so their messages and codes are the domain's. The 64 KB body limit bounds the input. `id` is parsed from digits to a number and documented as `type: integer, minimum: 1` with the pagination override technique of M1.
- **`expand`.** `keyword` is looked up with `findByKeyword`. `shortUrl` must parse as an `http` or `https` URL whose `origin` equals `PUBLIC_URL` and whose path is `/<keyword>` or `/<keyword>/`; its query and fragment are ignored, so a shared link with tracking parameters expands. Anything else is 400 `query.shortUrl` "Give a short URL of this site". This parser is strict on the origin, unlike the loop check (decision 6). `GET /links/expand` is a static route and wins over `/links/:id`.
- **`POST /links` status.** 201 and 200 have the same body; the status is the only difference, as [ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md) and the criteria ask.
- **No `GET` changes state**, and there is no action endpoint, no JSONP and no script answer: an unknown `/api/v1` path stays a 404 Problem.

**The link object** (`linkSchema`, OpenAPI component `Link`, issue 1):

```ts
export const linkSchema = z.object({
  id: z.number().int(),
  keyword: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  shortUrl: z.string(),                 // shortUrlFor(config.publicUrl, keyword), built on the server
  clickCount: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  createdBy: z.object({ id: z.uuid(), username: z.string() }).nullable(),   // null once the user is deleted, or for the operator
}).meta({ id: 'Link' });
```

No IP address exists anywhere to return. `toLinkBody(record, publicUrl, usernames)` builds it; the routes get the usernames with one `usernamesById(db, ids)` call per answer (one id for a single link, at most 100 for a page). A creator id with no user left gives `null`.

### Link list (`GET /links`, issue 4)

**Query** (`listQuerySchema = pagedQuerySchema.extend({ … })`, strict). Every link-specific parameter is optional, and an empty value means "not given". `page=` and `pageSize=` with an empty value stay a 400, as M1 defined.

| Parameter | Values | Default |
|---|---|---|
| `q` | any text, at most 200 characters and at most 10 `*` wildcards after merging runs, matched as typed (not trimmed) | no search |
| `field` | `all`, `keyword`, `url`, `title` | `all` |
| `clicksOp`, `clicks` | `gt` or `lt`; a whole number of 0 or more (digits only, at most 9) | no filter |
| `dateOp`, `dateFrom`, `dateTo` | `before`, `after`, `between`; `YYYY-MM-DD` dates | no filter |
| `sort` | `createdAt`, `keyword`, `url`, `title`, `clicks` | `createdAt` |
| `order` | `asc`, `desc` | `desc` for `createdAt` and `clicks`, `asc` for the others |
| `page`, `pageSize` | M1 pagination: page 1 or more, page size 1 to 100 | 1, 25 |

**Cross-field rules** (`parseListQuery`, unit-tested, throws `problem.validation` with `query.` fields):
- `q` with more than 10 `*` after runs of `*` are merged into one: `query.q` "Use at most 10 wildcards".
- `clicks` that is not digits: `query.clicks` "Use a whole number of 0 or more" (`abc`, `-1`, `1.5`).
- `clicksOp` with no `clicks`: the filter is off. `clicks` with no `clicksOp`: `query.clicksOp` "Choose more than or fewer than".
- A date that is not `YYYY-MM-DD`, or not a real day (`2026-02-30`), or before 1970 or after 9999: `query.dateFrom` or `query.dateTo` "Use a date as YYYY-MM-DD".
- `dateOp` with a missing date it needs (`dateFrom` for all three, `dateTo` for `between`): that field, "Give the date". A date without `dateOp`: `query.dateOp` "Choose before, after or between". `between` with `dateTo` before `dateFrom`: `query.dateTo` "The end date is before the start date".

**Day boundaries** (`days.ts`). `dayStart(date, timeZone): Date` gives the UTC instant at which that calendar day begins in the zone, computed in TypeScript with `Intl.DateTimeFormat(…, { timeZone, hourCycle: 'h23', … }).formatToParts`: start from midnight UTC of the date, read the zone's wall time at that instant, correct by the difference, and repeat once, which settles daylight-saving changes (a day that starts at 01:00 local because of a change starts then). Unit tests cover a winter day, a summer day and both change days in `Europe/Berlin`, and `America/Sao_Paulo` days that begin at 01:00. The instants go into SQL as `timestamptz` parameters; PostgreSQL does no zone arithmetic.

**SQL** (`listLinks`). The filters are one `WHERE` of `AND`ed clauses, and the search over `all` is one parenthesised `OR`, so a filter always applies:
- **Search.** Runs of `*` are merged, the text is escaped (`\` to `\\`, `%` to `\%`, `_` to `\_`), then `*` becomes `%`, and the pattern is `%<text>%` with `ILIKE … ESCAPE '\'`. `field=all` is `(keyword ILIKE p OR url ILIKE p OR title ILIKE p)`. The database's collation makes the match case-insensitive for non-ASCII letters too.
- **Clicks.** `click_count > n` or `click_count < n`.
- **Dates.** `before D` is `created_at < dayStart(D)`; `after D` is `created_at >= dayStart(D)`; `between A and B` is `created_at >= dayStart(A) AND created_at < dayStart(B + 1 day)`, so both days are included whole.
- **Order.** Through a fixed map from the validated enum to a column expression, never from text: `created_at`, `keyword`, `url`, `coalesce(title, url)` (what the table shows) or `click_count`, with `ASC` or `DESC` from a second fixed map, then always `id DESC`, so paging is stable.
- **Snapshot.** The three reads run in one `REPEATABLE READ READ ONLY` transaction that starts with `SET LOCAL statement_timeout = '5s'`, so "Display X to Y of Z" and the page agree and no search runs long: `getLinkTotals(tx)`; `SELECT count(*), coalesce(sum(click_count), 0) FROM links WHERE …`; and the page with `LIMIT pageSize OFFSET (page - 1) * pageSize`, skipped when the offset is past the count (M1). A timeout is a 503 `unavailable` from the catch-all.
- **Indexes.** `links_created_at_idx (created_at DESC, id DESC)` serves the default order; `links_click_count_idx (click_count DESC, id DESC)` the clicks order; the unique keyword index the keyword order. Search, URL and title orders scan the table, which is fast enough at the expected size of tens of thousands of links ([ADR 0002](../adr/0002-single-application-and-database.md); no search index).

**Answer** (`linkPageSchema`, component `LinkPage`):

```ts
pagedResponseSchema(linkSchema, {
  summary: z.object({
    allLinks: z.number().int(),        // getLinkTotals().links, ignores the filters
    allClicks: z.number().int(),       // getLinkTotals().clicks
    matchedClicks: z.number().int(),   // sum of click_count over the matching links
  }),
})
```

`totalItems` is the number of matching links. Invalid parameters never reach SQL: every value is checked first, and the text goes in only as a bound parameter.

### Audit events

Written through `audit()`. The allow list already holds `requestId`, `linkId`, `keyword` and `previousKeyword`; issue 3 adds `urlChanged` and `titleChanged`. The long URL and the title are never logged ([ADR 0013](../adr/0013-logging-and-health.md)).

| Event | Actor | Fields | Written by |
|---|---|---|---|
| `link.created` | the creator | `requestId`, `linkId`, `keyword` | issue 1 (`createLink`; not with `audit: false`, not for `existing`) |
| `link.updated` | the caller | `requestId`, `linkId`, `keyword`, `previousKeyword` when renamed, `urlChanged`, `titleChanged` | issue 3 (only when something changed) |
| `link.deleted` | the caller | `requestId`, `linkId`, `keyword` | issue 3 |

### Quick shorten and prefix shortening (issue 8)

**`resolvePrefixShorten(rawUrl)`.** The redirect module (M4) calls it with the raw request URL, path and query string, for a path that does not match a keyword.
- It matches `^/(https?):\/\/?(.+)$`, case-insensitive on the scheme. `/https:/x` (a proxy merging slashes) counts as `https://x`.
- The target is `<scheme in lower case>://<the rest>`, query string included, taken as received (still percent-encoded where the browser encoded it). A browser never sends a fragment, so none can arrive.
- It answers `/admin/new?url=` followed by `encodeURIComponent(target)`, a path without origin, which redirect turns into the 302 to `PUBLIC_URL` plus that path.
- Anything else (`/ftp://x`, `//https://x`, `/https:`, `/abc`) answers `undefined`.
- The pattern's `[^/]` after the slashes is stricter than `.+`: `/https://` and `/https:///x` answer `undefined`, so the redirect answers its not-found page.
- Example: `/https://example.com/a?b=1&c=2` gives `/admin/new?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2`.

Nothing is created by any of this: the page creates a link only through `POST /api/v1/links` after the user confirms. There is no `?u=` page: `/admin?u=…` is the link list with an unknown parameter, which it drops.

**The confirmation cannot be rushed.** The quick-shorten page never autofocuses Shorten. When it opens with pre-filled values, Shorten ignores activation for the first 500 ms after the form is shown, so a click or key press meant for the previous page cannot confirm it.

**Sign-in on the way.** A signed-out visitor who opens `/admin/new?url=…` is sent to `/login?next=…` and back. `safeNext` refuses a literal `//`, so the 401 handler (`App.tsx`) now writes the query of `next` as `new URLSearchParams(search).toString()`, which percent-encodes `/` and `:`. A pre-filled URL typed by hand as `?url=https://x` therefore also survives the sign-in.

**Bookmarklet** (`bookmarklet.ts`):

```ts
export function bookmarkletCode(publicUrl: string): string;
// javascript:(function(){window.open(<JSON string of publicUrl + '/admin/new?url='>+encodeURIComponent(location.href)
//   +'&title='+encodeURIComponent(document.title),'_blank','noopener')})();
```

- `publicUrl` comes from `GET /api/v1/site` and is inserted with `JSON.stringify`, so no quote can break out.
- It authenticates nothing by itself. It opens this site's page in a new tab, where the browser sends the session cookie (`SameSite=Lax` allows a top-level navigation). The page's `POST` carries this site's `Origin`, so the M2 rules apply unchanged.
- `noopener` keeps the new tab from reaching the page it came from.
- React 19 refuses a `javascript:` URL in `href`, so the Tools page sets the attribute with `setAttribute` in an effect after render. Clicking it inside the admin app does nothing harmful: the page's CSP has no `'unsafe-inline'`, so the browser blocks the navigation. The page also cancels the click and shows "Drag this button to your bookmarks bar".

### Shared schemas and strings

`src/shared/links.ts` exports the rules above and `createLinkBodySchema`, `linkPatchBodySchema`, `expandQuerySchema`, `listQuerySchema`, `linkIdParamsSchema`, `linkSchema` and `linkPageSchema`. Responses are plain `z.object`s and inputs `z.strictObject`s, as the route rules require.

New catalogue namespaces: `links.*` (refusal messages, list field messages, `notFound`, `noFreeKeyword`), `web.links.*`, `web.linkDetail.*`, `web.quick.*` and `web.tools.*`. Texts the user sees, among others:

| Key | Text |
|---|---|
| `links.urlScheme` | Use an address that starts with http:// or https:// |
| `links.urlInvalid` | This is not a valid web address |
| `links.urlCredentials` | Addresses with a user name or password are not accepted |
| `links.urlTooLong` | Use at most 2,048 characters |
| `links.shortUrlLoop` | This is already a short URL of this site |
| `links.keywordInvalid` | Use 1 to 100 characters: letters, digits, - and _ |
| `links.keywordReserved` | This keyword is reserved |
| `links.keywordTaken` | This keyword is already taken |
| `links.urlTaken` | Another link already has this long URL |
| `links.titleTooLong` | Use at most 1,000 characters |
| `links.tooManyWildcards` | Use at most 10 wildcards |
| `links.noFreeKeyword` | No free keyword was found. Try again, or choose a keyword. |
| `links.notFound` | This link does not exist. |
| `web.links.display` | Display {from} to {to} of {total} URLs (`displayCounting`: …, counting {clicks} clicks) |
| `web.links.none` | No URLs. |
| `web.links.lessSpecific` | Try being less specific |
| `web.links.deleteTitle` | Really delete? |
| `web.links.deleteWarning` | The link and its click statistics are removed. This cannot be undone. |
| `web.links.deleted` | Link {shortUrl} deleted. |
| `web.links.created` | Link created |
| `web.links.existing` | This URL already has a short link |
| `web.links.updated` | Link updated |
| `web.links.keywordChanged` | The keyword changed. Click history stays with this link, but {oldShortUrl} stops working. |
| `web.links.retry` | Too many links created. Try again in {minutes} minutes. (`retry1` for one minute) |
| `web.links.copied` | Copied! |
| `web.linkDetail.asciiHost` | Shown in browsers as {host} |
| `web.tools.dragHint` | Drag this button to your bookmarks bar |

### Screens

Routes are relative to the router's basename `/admin`. Each mockup is a self-contained HTML file using the M2 theme (primary `blue.8` `#1971c2`, dimmed `gray.7`, error `red.9`) and real texts; the prototypes it follows were approved earlier.

| Screen | Route | Components (Mantine) | States | Follows | Mockup | Issue |
|---|---|---|---|---|---|---|
| Link list | `/` | Header row with `h1` "Links" and `Button` Add link; totals `Paper` (links, clicks, browser-locale numbers); filter `form` with `TextInput` search, `Select` field, `Select` clicks operator and `TextInput` number, `Select` date operator and two `TextInput type="date"`, `Select` sort and order, `Button` Search, `Button` Clear; summary line; `Table` with a visually hidden caption and sortable header buttons (`aria-sort`), cells short URL (link to detail), title over long URL (truncated, `Tooltip` with the full text on hover and focus; the URL is an anchor only when it matches `^https?://`), created date, clicks, actions Stats, Share, Edit, Delete; `Pagination` with First and Last; `Select` rows per page (10, 25, 50, 100) | loading (`Skeleton` rows, `aria-busy`); refetching (previous rows kept, `aria-busy`); empty ("No URLs." and, with a search, "Try being less specific"); field error (the server's message under its filter field, the table area shows an `Alert`); error (`Alert` with request id and "Try again"); delete dialog; delete failed (error notification that stays) | link list prototype | [link-list.html](M3-screens/link-list.html) | 5 |
| Delete confirmation | dialog on `/` and `/links/:id` | `Modal` with `role="alertdialog"`: short URL, title, URL, warning; `Button` Delete (red), `Button` Cancel | open; deleting (button busy); Escape or Cancel closes, focus back to the opener (on the list after a delete, to the `h1`) | link list prototype | [link-list.html](M3-screens/link-list.html) | 5 |
| Create dialog | dialog on `/` | `Modal` "Add link": `TextInput` Long URL, Custom keyword (optional), Title (optional) with their rules as descriptions; `Button` Shorten, Cancel; result `Alert` with the short URL, `CopyButton` ("Copied!"), title and URL, `Button` Open details, Close | form; inline error, no request (empty or invalid URL); submitting (button busy, fields kept); field errors from the server (taken, reserved, invalid keyword under Keyword); created; existing URL ("This URL already has a short link" with that link); other error, such as 429 (`Alert` in the dialog) | create prototype, without the QR (M6) | [create-link.html](M3-screens/create-link.html) | 6 |
| Edit dialog | dialog on `/` and `/links/:id` | `Modal` "Edit link": created, creator and clicks as dimmed text; `TextInput` Short keyword, Long URL, Title; warning `Alert` (yellow, `role="status"`) when the keyword differs; `Button` Save, Cancel | form; keyword changed (warning); saving; field errors (409 on Keyword or Long URL); saved ("Link updated" notification, dialog closes); not found (error notification, dialog closes, list refetched) | edit prototype, without "Fetch title" (M6) | [edit-link.html](M3-screens/edit-link.html) | 6 |
| Link detail | `/links/:id` | Back link (to the list with its last query); `h1` short URL without scheme; `Button` Edit, Delete; `Paper` with a read-only `TextInput` short URL and `CopyButton`, long URL (outbound anchor only for `^https?://`; a Unicode host also shows its punycode form, "Shown in browsers as xn--…"), title, created and updated dates with creator, clicks with "View statistics" (to `#stats`); share `Paper` (`id="share"`) with `Textarea` tweet text, counter "{n} / 280", plain `a` links "Share with Twitter" and "Share with Facebook"; statistics `section` (`id="stats"`) with the registered panels | loading; not found ("Link not found" with a link to the list, also for a malformed id); error with "Try again"; no statistics panel registered ("Statistics will appear here."); Unicode host; after Edit (page refetched); after Delete (to the list with a notification) | link detail prototype, without QR and public-page link (M6, M4) | [link-detail.html](M3-screens/link-detail.html) | 7 |
| Quick shorten | `/new` | `h1` "Quick shorten", intro; `Paper` form with `TextInput` Long URL, Title, Custom keyword; `Button` Shorten (never autofocused, inert for 500 ms after a pre-filled form appears), Cancel; result `Alert` with short URL, `CopyButton`, `Button` Open details, Go to links | pre-filled from `url`, `title`, `keyword`; empty; submitting; field error (taken keyword under Keyword, title and URL kept); other error (`Alert`; the page stays usable); created; existing URL | quick-shorten prototype | [quick-shorten.html](M3-screens/quick-shorten.html) | 8 |
| Tools | `/tools` | `h1` "Tools"; bookmarklet `Paper` with the drag `Button` (`component="a"`, `href` set from code), hint, `Code block` with the code, `CopyButton` "Copy code", "Try it" link to `/new?url=https%3A%2F%2Fexample.com%2F&title=Example%20Domain`; "Shorten by typing" `Paper` with the example `https://sho.rt/https://example.com/page` built from `PUBLIC_URL` | loading (`GET /site`); ready; dragged-click hint | tools prototype | [tools.html](M3-screens/tools.html) | 8 |

**Changes from the prototypes.**
- The shell keeps the M2 navigation (Links, Tools, Users, Account, About), without "API" (M6).
- No QR code, "Fetch title" button or public statistics link yet (M6, M6, M4).
- The totals card shows the overall links and clicks; the matching figures are in the summary line above the table ("Display 1 to 12 of 12 URLs, counting 940 clicks"), as the criteria word it.
- Rows show the date in the site time zone as "Nov 28, 2026" (the M2 date format), not `2026-11-28`.
- The share links read "Share with Twitter" and "Share with Facebook", and open in a new tab with `rel="noopener noreferrer"`.
- The detail page shows the punycode form of a Unicode host.
- `PageHeading` moves focus to the `h1` only when the path changes, not when the query string changes, so a sort, search or page change keeps focus on the control used.
- The Stats action's accessible name is "Stats of {keyword}", not "Statistics of {keyword}": the name must contain the visible text "Stats" (axe `label-content-name-mismatch`, WCAG 2.5.3). The other actions follow the same pattern.
- The title text in a row is focusable, and its tooltip shows on focus as well as on hover.
- A search, filter or sort change from the form always returns to page 1; the summary line is hidden while the requested page is past the last.

**Admin app structure.**
- **Registry.** `ScreenDef` gains `section?: string`: the path of the navigation entry that is active for the screen. New entries: `/links/:id` (section `/`), `/new` (section `/`); `/` and `/tools` get their real pages. The shell finds the current screen with React Router's `matchPath` over the registry's shell screens and marks the entry `def.section ?? def.path` active, so `/links/5` and `/new` highlight Links.
- **List state in the URL.** `listState.ts` turns `URLSearchParams` into the list state and back with the API's own parameter names, leaving out defaults and empty values, so `/admin?q=docs&clicksOp=gt&clicks=10&page=2` is the address of a view. The filter form keeps its own draft and writes the URL on Search (or Enter); a header click, a page link or a page-size change writes it at once; page size and every filter change reset `page`. Each write is a history push, so Back steps through list states. Clear navigates to `/`. The query key is `['links', canonicalSearch]` and the request is `GET /links?<canonicalSearch>`: the table and every figure are the server's answer, never adjusted in the browser. After a delete leaves a page past the last one, the list replaces the URL with the last page.
- **Field errors.** The list query's 400 is shown under the filter it names; `ApiError.fieldErrors()` now drops a `query.` prefix as it drops `body.`.
- **Notifications** (`app/notify.ts`): `notifySuccess(message)` closes after 5,000 ms and renders with `role="status"`; `notifyError(title, message)` has `autoClose: false` and `role="alert"`. `<Notifications position="top-right" />` sits in `main.tsx`, inside `MantineProvider`.
- **Forms** (`linkForm.ts`). The create dialog, the edit dialog and quick shorten all add `https://` to a URL typed without a scheme (`withScheme`: no `^[a-z][a-z0-9+.-]*:` at the start), check it with `checkUrl` and send nothing on an inline error. The create forms leave an empty keyword and an empty title out of the body. The edit dialog sends only the changed fields; an unchanged save sends `{}` and succeeds, and an emptied title is sent as `null`.
- **Mutations.** Create, edit and delete invalidate `['links']` (and `['link', id]`), so lists and figures are fetched again; nothing is prepended.
- **Outbound links** (`OutboundLink.tsx`). A stored URL is rendered as an anchor only when it matches `^https?://` (always true for stored links, checked again here), with `target="_blank"` and `rel="noopener noreferrer"`; otherwise as text.
- **Statistics slot** (`links/panels.tsx`): `export const linkDetailPanels: LinkDetailPanel[] = []`, with `LinkDetailPanel = { id: string; order: number; render(link: Link): ReactNode }`. The detail page renders them in order inside `section#stats`; stats registers its panel by adding an entry to this array in `panels.tsx`, without editing the page.
- **Share box.** The tweet text starts as "<title or URL> <short URL>" and is editable; the counter counts code points. Twitter is `https://twitter.com/intent/tweet?text=<encoded text>`, Facebook `https://www.facebook.com/sharer/sharer.php?u=<encoded short URL>`. Both are plain `a` elements, so nothing is requested from those sites before a click, and the admin CSP is not touched.
- **Copy.** Mantine `CopyButton` (the Clipboard API, available on HTTPS and on localhost); its label changes to "Copied!" for 2 seconds.
- **Titles and focus.** Each screen keeps one `h1` and "<screen> · <site name>" as document title; the detail page's title is its short URL.

### Operator and contributor documentation touched in M3

- **README, "Using Shortforge":** creating links, the bookmarklet on the Tools page, `ALLOW_DUPLICATE_URLS` and `KEYWORD_LENGTH`, the reserved keywords, the creation limit of 60 per minute per user, and that titles are fetched only from public addresses on ports 80 and 443 (with the NAT64 caution of ADR 0027: do not run Shortforge behind a NAT64 gateway that uses its own prefix, or block that prefix at the firewall).
- **README, "Short links can be guessed":** a short link is not a secret. Random keywords make guessing harder but not impossible, more so when they are short; keep `KEYWORD_LENGTH` at 6 or more, and do not shorten links to documents that must stay private.
- **README, "API":** the link endpoints by example with a bearer key (`curl -H "Authorization: Bearer $SHORTFORGE_KEY" -d '{"url":"https://example.com"}' …/api/v1/links`); 201 versus 200.

## Data

**Migration order.** One migration, generated by `drizzle-kit generate --name links` from `src/server/links/schema.ts` (already matched by `./src/server/*/schema.ts`), appended to the journal after `0002_api_keys`. The Drizzle columns are `bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity()` and `bigint('click_count', { mode: 'number' })`, so the application sees numbers.

| Order | File | Issue | Creates |
|---|---|---|---|
| 1 | `drizzle/0003_links.sql` | 1 | `links`, its constraints and indexes, the foreign key to `users` |

```sql
-- 0003_links.sql
CREATE TABLE "links" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "keyword" text NOT NULL,
  "url" text NOT NULL,
  "url_normalized" text NOT NULL,
  "title" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "created_by" uuid,
  "click_count" bigint DEFAULT 0 NOT NULL,
  CONSTRAINT "links_keyword_unique" UNIQUE("keyword"),
  CONSTRAINT "links_keyword_format" CHECK ("keyword" ~ '^[A-Za-z0-9_-]{1,100}$'),
  CONSTRAINT "links_url_length" CHECK (char_length("url") BETWEEN 1 AND 2048),
  CONSTRAINT "links_url_scheme" CHECK ("url" ~* '^https?://'),
  CONSTRAINT "links_title_length" CHECK ("title" IS NULL OR char_length("title") <= 1000),
  CONSTRAINT "links_click_count_nonnegative" CHECK ("click_count" >= 0),
  CONSTRAINT "links_updated_after_created" CHECK ("updated_at" >= "created_at")
);
--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_created_by_users_id_fk"
  FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "links_url_normalized_idx" ON "links" USING hash ("url_normalized");
--> statement-breakpoint
CREATE INDEX "links_created_at_idx" ON "links" USING btree ("created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "links_click_count_idx" ON "links" USING btree ("click_count" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "links_created_by_idx" ON "links" USING btree ("created_by");
```

| Table | Owner | Rules |
|---|---|---|
| `links` | links | `id` a `bigint` identity (the stats tables reference it as `bigint`); keyword unique, case-sensitive, 1 to 100 characters of `A-Za-z0-9_-` (check); `url` 1 to 2,048 characters and `http`/`https` (check); `title` at most 1,000 characters; `click_count` 0 or more; `created_by` set to `NULL` when its user is deleted |

- **`url_normalized` has a hash index**, plain and not unique, which serves the duplicate lookup, `findByUrl` and `getLinksWithSameUrl` (decision 3). A B-tree entry is limited to about 2,700 bytes, and a URL of 2,048 non-ASCII characters can take 8 KB in UTF-8, so a B-tree on this column would make such inserts fail. A hash index stores a 4-byte hash, has no such limit and serves equality, which is the only lookup. There is no unique index on it, nothing changes it at startup, and changing `ALLOW_DUPLICATE_URLS` needs no schema change. Duplicates that exist when the setting is turned off stay; only new creations and URL edits are judged.
- **`links_created_by_idx`** keeps `ON DELETE SET NULL` from scanning the table when a user is deleted.
- **Times** are written by the application, as in M2: the columns have no default.
- **`click_count`** has the default 0 for plain inserts; `createLink` writes it explicitly.
- **No IP address and no user agent** are stored. The personal data in this table is `created_by`, which the user's deletion empties.

**Existing data.** Nothing to move: no link existed before M3. Links from YOURLS arrive only through the importer (M5), which calls `createLink` with the same rules.

## Error handling and edge cases

**Answers by cause.**

| Cause | Answer |
|---|---|
| A rule fails on create or edit | 400 `validation`, `errors: [{ field: 'body.<field>', message }]`; nothing stored |
| Custom keyword taken (also lost in a race) | 409 `conflict`, field `body.keyword` |
| Edited URL belongs to another link (duplicates off) | 409 `conflict`, field `body.url` |
| Existing URL on create (duplicates off) | 200 with the existing link; nothing created |
| Ten random keywords in a row taken or reserved | 503 `unavailable`, "No free keyword was found. Try again, or choose a keyword." |
| The 61st creation in a minute by one user | 429 `rate-limited` with `Retry-After`; nothing stored |
| Unknown or deleted link id | 404 `not-found`, "This link does not exist." |
| Malformed id (`abc`, `0`, 16 digits) | 400 `params.id` |
| Invalid list parameter, more than 10 wildcards | 400 with its `query.<name>`; no SQL runs |
| A list query over 5 seconds | 503 `unavailable` (statement timeout) |
| Session without the right `Origin` on `POST`, `PATCH`, `DELETE` | 403 "Origin not allowed" |
| A body on `DELETE /links/:id` | 400 `validation`, field `body` (M1 `refuseBody`) |
| Title fetch refused, failed, slow, busy, encoded, not HTML | The link is created; title is the URL (or `null` with `skipTitleFetch`) |
| Any other database error | 500 `server-error` with a request id; the log has class, code and constraint, never SQL or values |
| Database down | 503 `unavailable` from the M1 catch-all |

**Edge cases.**
- **`ALLOW_DUPLICATE_URLS` true.** No lock and no lookup; two creations of one URL make two links; editing a URL never answers `url_taken`.
- **Turning duplicates off later.** Existing duplicates stay. A new creation of such a URL answers the oldest of them.
- **A keyword and an existing URL.** With duplicates off, `{ url: <existing>, keyword: 'new' }` answers 200 with the existing link, whose keyword differs; the dialog says "This URL already has a short link" and shows it.
- **Lost race on a custom keyword.** The early check passes, another request inserts the keyword first; `ON CONFLICT DO NOTHING` returns no row and the answer is 409. No title was fetched in vain except in this race.
- **Rename to one's own keyword.** Not a change; 200.
- **Rename to a reserved word in another case** (`Admin`): 400 `keyword_reserved`.
- **Edit that clears the title.** Stored as `NULL`; the list and detail show the URL in its place; there is no fetch on edit.
- **Concurrent edit and delete.** The edit holds the row lock; the delete waits, then deletes; an edit that starts after the delete gets 404.
- **Deleting a user.** Their links stay with `createdBy: null`, shown as "a deleted user" on the detail page. Links created by the operator (importer, `OPERATOR`) have `created_by` `NULL` from the start.
- **IDN and IPv6 hosts.** The normaliser uses the parser's host (punycode, bracketed IPv6), so `https://bücher.example/` and `https://xn--bcher-kva.example/` are one URL; `url` keeps what was typed, and the detail page shows both forms.
- **A URL with `\`, a tab, a newline or a bidirectional control**, which a browser or a reader would see differently from the text: refused, never cleaned.
- **Titles with zero-width or bidirectional characters**: those characters are removed by `cleanTitle`.
- **Short-URL loop with another port, scheme or a trailing dot.** `http://sho.rt/x`, `https://sho.rt.:8443/x` and `https://<the server's own address>/x` are refused when `PUBLIC_URL` is `https://sho.rt` (decision 6). `expand` still accepts only the exact origin.
- **DNS rebinding.** The host is resolved once per hop, every address checked, and the connection made to the checked address; a name that answers a public address first and a private one later cannot redirect the connection.
- **A name with one public and one private address**: refused, no connection.
- **Redirect to a private address, to the site itself, to port 8080, or a fourth redirect**: not requested; title falls back.
- **Huge or slow pages**: 3 seconds and 256 KB in all, then the title from what was read, if any. A page that is all `<` characters, or repeats `<title>` without closing it, costs one linear scan.
- **A burst of creations**: from the ninth concurrent fetch on, titles fall back to the URL at once.
- **Prefix with a query.** `/https://example.com/a?b=1&c=2` keeps `b` and `c` inside the encoded `url`, and the quick-shorten form shows `https://example.com/a?b=1&c=2`.
- **Opening `/admin/new` creates nothing**, whatever its query; a link appears only after Shorten, and not from a click made within 500 ms of the form appearing.
- **Bookmarklet on a page with `&`, `#` or quotes in its title**: `encodeURIComponent` keeps them; the form shows the title as it was.
- **Clicking the bookmarklet inside the admin app**: blocked by the CSP and cancelled by the page; the hint appears.
- **Delete from a stale list.** The row's link was deleted elsewhere: 404, an error notification that stays, the list refetched.
- **Very large counts.** `click_count` is `bigint`; JSON numbers stay exact up to 2^53, far beyond any count this product reaches.

## Testing approach

The levels are those of M1 and M2: unit (Vitest, no database), integration (Vitest with Fastify `inject` on a real PostgreSQL, `*.integration.test.ts`, one fresh database per file), contract (`expectContract` on every answer), component (Vitest with jsdom) and end to end (Playwright on the image). No test reaches the internet: server tests never use the real fetcher against outside hosts, and browser tests use `.invalid` and `.test` hosts or pass titles.

**Test seams.** Dependencies are injected; tests do not use `vi.spyOn` on named ES-module exports, which ES modules do not allow. Where a module function must be replaced, the test injects it or uses `vi.mock` of the module.
- `createLinks({ db, config, fetchTitle, randomKeyword, ownAddresses })`. In tests `fetchTitle` defaults to `async () => null` (`linksApp` sets it); a test that needs it passes a recording fake that counts calls and answers a fixed title. A keyword generator that answers a fixed list forces collisions and the 503.
- `createTitleFetcher({ resolve, isPublicAddress, ownAddresses, ports, timeoutMs, maxBytes, maxInFlight })`: a stub resolver that answers fixed records and counts its calls; a classifier that also accepts `127.0.0.1`, so a local test server can play a public site. The production `fetchTitle` takes no options. `randomKeyword`'s use of `crypto.randomInt` is checked with `vi.mock('node:crypto')`.
- `testConfig({ ALLOW_DUPLICATE_URLS: 'true', SITE_TIMEZONE: 'Europe/Berlin', KEYWORD_LENGTH: '1' })` for the setting-dependent cases.
- **Locale.** Sort tests use ASCII data of one case (`alpha-1`, `beta-2`), so the result is the same in the `C` collation and in the `en_US.utf8` collation of the Compose PostgreSQL image; only the case-insensitive search tests use non-ASCII letters, and they assume a UTF-8 database, which the image creates.

**Shared test helpers** (`src/server/test/links.ts`, issue 1):
- `linksApp(db, config?, deps?)` builds the app with `createAccounts` (fake passwords) and `createLinks` (with `fetchTitle` answering `null` unless given), so link tests use the real `authenticate`;
- `createTestLink(links, actor, input?)` creates a link through `createLink` with a unique keyword and URL;
- the M2 helpers `createTestUser`, `signIn`, `bearerFor` and `ORIGIN` are reused.

**Contract tests.** Every route's every listed status is asserted with `expectContract` against its response schema, or against `Problem` for an error: `POST /links` 201, 200, 400 (each refusal code), 401, 403, 409, 415, 429, 503; `GET /links` 200, 400; `GET /links/expand` 200, 400, 404; `GET /links/:id` 200, 400, 404; `PATCH /links/:id` 200, 400, 404, 409 (both fields); `DELETE /links/:id` 204, 400, 404. The OpenAPI test validates the document with `@readme/openapi-parser` and checks that `Link` and `LinkPage` are components and that the six operations are listed under the `links` tag.

**Authentication matrix.** Issues 3 and 4 add their routes to the "either" rows: no credential 401; a session with `Origin` passes; a session without or with a foreign `Origin` 403 on `POST`, `PATCH` and `DELETE`; a key passes without `Origin`; a revoked key 401; a bad Bearer with a valid cookie 401. A second user runs the rows, since all users are equal.

**Absence checks.** The OpenAPI document has no path with `jsonp`, `callback` or `action`; no `GET` route of the feature writes (each `GET` test counts rows and `updated_at` before and after); `GET /admin?u=https%3A%2F%2Fexample.test%2F` serves the app shell and creates no link (count before and after), and the e2e quick-shorten flow checks that `/admin?u=…` shows the link list.

**Time limits.** The linear-time tests run each case under `expect(duration).toBeLessThan(50)` (milliseconds), after one warm-up call.

| Issue | Unit | Integration (PostgreSQL) | Contract, component and end to end |
|---|---|---|---|
| 1 Model and createLink | `checkUrl`: 2,048 and 2,049 code points, empty, whitespace only, `example.com` and `mailto:x`, `ftp://x`, `javascript:x` (`url_scheme`), `HTTP://x` passes, `http:x`, `https://a b`, a tab, `\`, U+202E (`url_invalid`), a URL with a user name and password in its authority (`url_invalid`), the loop on `https://sho.rt/x`, `http://SHO.RT:8443/x`, `https://sho.rt./x`; `normalizeUrl`: case, default ports, trailing dot, `/a` versus `/a#x`, empty path, IDN, IPv6; `checkKeyword` and every reserved word in every case, `.well-known`, `robots.txt`, `a.b` (invalid), `-` and `_` pass, 100 and 101 characters; `checkTitle`: 4,001 raw code points refused before cleaning, 1,001 after cleaning refused; `cleanTitle`: tags, whitespace, control characters, U+200B and U+202E removed, `0`, `a &amp; b` kept, 64 KB of `<` under 50 ms; `randomKeyword`: alphabet, length, `crypto.randomInt` used (`vi.mock`); `urlLockKey` stable and signed 32-bit; `toLinkBody` | Migration creates the table, constraints, indexes (hash on `url_normalized`), the foreign key with `SET NULL` (from `information_schema` and `pg_indexes`); time columns have no default; no IP or user-agent column; the database refuses a 101-character keyword, a keyword with `.`, a 2,049-character URL and a 1,001-character title by direct `INSERT`; a 2,048-character URL of 4-byte characters inserts (the hash index has no size limit); `createLink`: each refusal code with nothing stored and the recording fetcher not called; an IP-literal URL equal to an injected own address `short_url_loop`; `url` stored trimmed and otherwise as given; `abc` and `ABC` two links; duplicates off: existing answered with `existing`, no fetch, no event; two concurrent creations of one URL give one row and the same id; duplicates on: two links; `https://EXAMPLE.com:443/a` existing for `https://example.com/a`; random keyword of `KEYWORD_LENGTH`; a generator that collides 9 times then succeeds; 10 collisions give 503 and no row; reserved draws counted; two concurrent random creations with a generator that answers the same first keyword both succeed; title: given title cleaned, empty title fetched after every check and outside the transaction (the fake fetcher reads `pg_stat_activity` and finds no open transaction of the pool), fetch `null` gives the URL, `skipTitleFetch` gives `null`, with `tx` no fetch; with `tx`: the lookups see a link inserted earlier in the same uncommitted transaction, a refusal leaves the caller's transaction usable (a later insert in it commits), `createdAt` and `clickCount` stored; `created_by` the actor, `createdBy: null` stored as `NULL`, the `OPERATOR` actor stored as `NULL`; one `link.created` with `linkId` and `keyword` and no URL, none with `audit: false`; `findByKeyword` case-sensitive; `findByUrl` list and `[]`; `getLinkById`; `incrementClickCount` inside a transaction that rolls back leaves the count; `isKeywordAvailable` four answers; deleting a user leaves their links with `created_by` null (completes the M2 check); a forced database error reaches the catch-all as 500 without its text | Lint fixture: a deep import into `links`, `accounts` importing `links`, and `links/create.ts` importing `../accounts/schema.js` fail, `links/schema.ts` importing it passes; `drizzle-kit generate` leaves `drizzle/` unchanged in CI |
| 2 Title fetch | `isPublicAddress` with every listed range, both edges of each, `::ffff:10.0.0.1`, `::ffff:a00:1`, `::10.0.0.1`, `64:ff9b::7f00:1`, `64:ff9b::808:808` (public), `2002:7f00:1::`, `2002:0808:0808::` (public), a Teredo address, `fe80::1%eth0`, `[::1]` with brackets, `8.8.8.8` and `2606:4700::1` public; ports 8080 and 22 refused before resolving; with a stub resolver: one public and one private record refused without connecting, an own address refused; `resolveHost` with a fake `Resolver`: both families, `ENODATA` of one, abort calls `cancel()`; charset detection (header, BOM, `meta charset`, `http-equiv`, `utf-16` in `meta` read as UTF-8, unknown label); title extraction with attributes, upper case, entities (`&amp;`, `&#x27;`, `&eacute;`), tags inside, no closing tag (no title), 10,000 characters of title text cut to 4,096 before decoding, 1,001 code points cut; 256 KB of repeated `<title>` without a closing tag under 50 ms | A local HTTP server on `127.0.0.1` with the test classifier: a title is read; 302 to a host the stub resolves to `10.0.0.1` is not requested (the second server counts zero hits) and the title falls back; three redirects followed, the fourth aborts; a redirect to port 8080 not requested; 300 KB page cut at 256 KB (title found before the cut, server sees the socket closed); a server that sends more than its `Content-Length` is cut at 256 KB; `application/json` and `image/png` give `null`; a `Content-Encoding: gzip` answer gives `null` and the request carried `Accept-Encoding: identity`; a server that waits 5 s gives `null` after about 3 s; ISO-8859-1 and Shift_JIS pages give correct UTF-8; the resolver that answers a different address on its second call is called once per hop and the server at the first address gets the request; with `maxInFlight` 8 and a slow server, the ninth concurrent fetch answers `null` at once and the server sees 8 connections; `HTTP_PROXY` and `HTTPS_PROXY` pointing to a local proxy see no connection; the production `fetchTitle` against the `127.0.0.1` server makes no connection (zero hits); `createLink` with a URL on a private address stores the URL as title, or `null` with `skipTitleFetch`; a refused creation (taken keyword) makes no request; the debug lines hold only `reason` and `code` | — |
| 3 Endpoints | `forRoute`: entries of one bucket share one limiter, an entry that differs in `max`, `timeWindowMs` or key identity throws | `POST /links` 201 for a session with `Origin` and for a key, 200 for an existing URL, 401, 403 without `Origin`; each refusal code to 400 with `body.url` or `body.keyword`; 409 `body.keyword`; 503 with the colliding generator; the 61st creation by one user in a minute 429 with `Retry-After` and no 61st row, counted across the user's session and key together, while a second user still passes; the limit before validation and Origin (the 61st call with a body whose URL breaks the rules, and one without `Origin`, are 429); `GET /links/:id` 200 with `shortUrl`, `createdBy`, no `ip` member, 404, 400; `PATCH`: title only changes only the title, rename keeps `clickCount` (set through `incrementClickCount`), `createdAt` and `createdBy` and answers the saved keyword, `{}` and an unchanged body 200 with no `updated_at` change and no event, taken keyword 409, URL of another link 409 `body.url` (duplicates off) and 200 (on), 404, 400 for each rule; another user edits and deletes the first user's link, and so does a key; `DELETE` 204 then 404, `GET` on the path never deletes, a body 400; `expand` by keyword, by short URL (with query and trailing slash), foreign origin 400, neither or both 400, unknown 404; audit lines for create, edit (with `urlChanged` and `titleChanged`) and delete with `linkId` and `keyword` and no URL or title; matrix rows | Contract for the five routes; OpenAPI lists them with `Link` |
| 4 List | `parseListQuery`: every rule above, `q` with 11 wildcards refused and `a***b` counted as one; the search pattern builder (`50%_off*` gives `%50\%\_off%%`, `a&b`, `http://x`); `dayStart` in `Europe/Berlin` for a winter day, a summer day and both change days, and in `America/Sao_Paulo` | Search in each field and in `all`, case-insensitive (`DOCS` finds `docs`, `Ü` finds `ü`), `*` wildcard, `%` and `_` literal, `a&b` and `http://x` as typed; `all` with a click filter returns only rows matching both (the old missing-parentheses defect); `clicks` `gt`/`lt` with 0; `clicks=` off; `abc` and `-1` 400 `query.clicks`; date `before` excludes the day, `after` includes it, `between` includes both, with links at 23:59 and 00:00 local in `Europe/Berlin`; malformed, impossible and incomplete dates 400; each sort and order (ASCII data) with ties broken by id descending; `page=0`, `page=`, `pageSize=101` 400; a page past the end 200 and empty; `summary.allLinks` and `allClicks` equal `getLinkTotals()` and ignore filters, and change when `click_count` is changed directly; `matchedClicks` sums the matching set; no `ip` anywhere; `getLinksWithSameUrl` includes itself; after `ANALYZE`, `EXPLAIN` of the default query with `SET LOCAL enable_seqscan = off` uses `links_created_at_idx`; the list transaction sets `statement_timeout` (read back with `current_setting` in a test hook); matrix row | Contract for `GET /links` |
| 5 List screen | `listState` round trip (defaults left out, empty values dropped, unknown parameters dropped); `formatCount(1284)` is `1,284` in `en-US`, `1.284` in `de-DE` | — | Component: the summary line with and without a filter; "No URLs." and the hint; a 400 on `query.clicks` shown under the clicks field; delete dialog Escape and focus return; success and error notifications (the error stays, success closes after 5 s with fake timers); a title `<script>` renders as text; a stored URL not matching `^https?://` renders as text; the shell highlights Links on `/links/5` and `/new`. Playwright list flows (below) with the accessibility check |
| 6 Dialogs | `withScheme`; body building leaves out empty keyword and title; mapping 409 and 400 field errors to fields | — | Component: empty URL shows the error and `fetch` is not called; scheme-less URL sent as `https://…` in the create and edit dialogs; an empty keyword and title are absent from the sent body; busy button; result with Copy and "Copied!"; existing-URL text; keyword warning appears only when the keyword differs; the edit sends only changed fields. Playwright dialog flows with the accessibility check |
| 7 Detail | Share URLs from a title with `&` and `#`; counter in code points | — | Component: the slot renders registered panels in order and the empty text without any; a Unicode host shows its punycode form. Playwright detail flows with the accessibility check |
| 8 Quick shorten and tools | `resolvePrefixShorten`: `/https://example.com/a?b=1&c=2`, `/http://x`, `/https:/x`, `/HTTPS://x`, `/https:`, `/ftp://x`, `//https://x`, `/abc`; `bookmarkletCode` escapes the origin and uses `encodeURIComponent` for both values; the 401 handler's `next` survives `safeNext` for `/new?url=https://x` | — | Component: pre-fill from the query; Shorten is not focused and ignores a click within 500 ms (fake timers), then works; a taken keyword keeps title and URL. Playwright quick-shorten and tools flows with the accessibility check on both pages |

**Browser flows** (Playwright on the image, CI `e2e` job, a fresh database each run).
- **Users and budgets.** The `auth` project (`auth.setup.ts`), after its one admin sign-in, creates one user per link spec (`links-list`, `links-dialogs`, `links-detail`, `links-quick`, `links-counters`) one after the other through `POST /users` with the admin's password. Each re-authentication is counted and then refunded, so the admin's sign-in budget ends where it started, and no spec signs in as the admin. For each user it signs in once (that user's own budget), stores the session in `test-results/.auth/links-<spec>.json`, and creates one API key, stored in `test-results/.auth/links-keys.json`. The global teardown removes `test-results/.auth/`.
- **Creation budget.** Creations count per user, sessions and keys together: 60 per minute per spec user. Each link spec therefore runs its tests in order in one worker (`test.describe.configure({ mode: 'default' })`), seeds every link it needs once in `beforeAll` through `seedLinks(key, specs)` with one key, and keeps within this budget: at most 40 seeded links and at most 15 creations through the browser per file. `seedLinks` waits `Retry-After` on a 429 and retries, so `beforeAll` has a timeout of 90 seconds; each test keeps the default 30 seconds.
- **Fresh data per test.** `beforeAll` gives every test its own token (`e2e-<8 hex>`), carried in the keyword, URL and title of that test's links, and each test looks only at the list filtered by `q=<its token>`. No test reads another test's links, and the overall totals are asserted only in `links-counters.spec.ts`.
- **No internet.** Seeded and typed URLs use hosts under `.test` and `.invalid` (for example `https://docs-<token>.example.test/guide`), and seeds pass their titles; a creation without a title falls back to the URL after the resolver finds no address.
- **Addresses.** Each spec file has its own range: 8 list, 9 dialogs, 10 detail, 11 quick shorten and tools, 12 counters (`runAddress(n)`).
- **Serial project.** `links-serial` runs only `links-counters.spec.ts`, with `fullyParallel: false` and `dependencies: ['auth', 'chromium']`, so it starts after every other spec that creates or deletes links has finished; the `chromium` project's `testIgnore` gains `links-counters.spec.ts`. The `about` project still runs after `chromium` and creates no link.
- **Accessibility.** `@axe-core/playwright` with the M2 tags, on each screen and with each dialog open, must report no violation.

The flows:
1. **List** (`links-list.spec.ts`):
   - rows show the title, or the URL when there is none, truncated with the full text in the tooltip; every row has Stats, Share, Edit and Delete;
   - search by keyword, by URL with `http://` in the text, by title; the address bar holds the search; reload and a copied address restore the view; Back steps to the previous state;
   - the click filter and the date filter (between two days typed into the date inputs); `clicks=abc` typed into the address bar shows the server's message under the clicks field;
   - sorting by a header with the keyboard (Enter), `aria-sort` follows;
   - 23 seeded links with 10 per page: page numbers, First and Last, the page links keep the search; page size 25 shows all;
   - Clear resets everything;
   - a search with no match shows "No URLs." and "Try being less specific";
   - "Display 1 to 10 of 23 URLs, counting 0 clicks" with the search active;
   - delete: the dialog shows short URL, title and URL; Escape closes it; Delete removes the row and the line shows 22;
   - delete failure: the link is deleted through the API first, then Delete in the stale dialog shows an error notification that stays until closed;
   - accessibility check of the list and of the open dialog.
2. **Dialogs** (`links-dialogs.spec.ts`):
   - create with a custom keyword: the result shows the short URL, Copy shows "Copied!" (clipboard permission granted), "Open details" opens the detail page;
   - an empty URL shows the inline error and no request is sent (request listener);
   - `example.test/<token>` is sent as `https://example.test/<token>`;
   - a taken keyword shows its error under Keyword and keeps the input; `admin` shows "This keyword is reserved";
   - an existing URL shows "This URL already has a short link" and the existing link;
   - edit all three fields: "Link updated", the row shows the new keyword; a changed keyword shows the warning; Cancel discards; an unchanged save succeeds;
   - edit a link deleted through the API: the "not found" error notification;
   - accessibility check with each dialog open.
3. **Detail** (`links-detail.spec.ts`):
   - Stats and Share in a row open `/admin/links/<id>`; Copy shows "Copied!";
   - the tweet text and counter; the Twitter and Facebook links are `a` elements with `rel="noopener noreferrer"`, and the network log has no request to `twitter.com` or `facebook.com`; there is no Tumblr link and no bookmarklet;
   - Edit updates the page; Delete with confirmation (Escape cancels first) goes back to the list with a notification;
   - `/admin/links/999999999` and `/admin/links/abc` show "Link not found" with a link to the list;
   - accessibility check.
4. **Quick shorten and tools** (`links-quick.spec.ts`):
   - `/admin/new?url=…&title=…&keyword=…` pre-fills the three fields; the number of links for the token (from `GET /links?q=`) is the same before and after opening the page; after the 500 ms guard, Shorten creates the link; the result opens the detail page;
   - a taken keyword shows the field error and keeps title and URL;
   - a signed-out context opening `/admin/new?url=https%3A%2F%2Fexample.test%2F<token>` is sent to Login, signs in as the spec's user and comes back with the field filled;
   - `/admin?u=https%3A%2F%2Fexample.test%2F<token>` shows the link list and creates nothing;
   - Tools: the drag button's `href` starts with `javascript:` and holds `PUBLIC_URL`; clicking it opens no page and shows the hint; Copy code copies it;
   - bookmarklet encoding: on a page whose title is `Tom & Jerry #1 "quoted" 'single'` and whose URL has a query, the bookmarklet's function runs with `window.open` replaced by a recorder; opening the recorded address shows that title and URL in the form;
   - "Try it" opens quick shorten pre-filled;
   - accessibility check of both pages.
5. **Counters** (`links-counters.spec.ts`, `links-serial` project): the header's overall links and clicks equal `GET /links`'s `summary` formatted in `en-US`; after a delete in the browser the refetched figures show one link fewer and the same number of clicks, since no link has clicks before M4. The drop in clicks is added to this flow with M4.

The path `/https://…` through the redirect module is tested by the M4 redirect issue.

### Build order

| Order | Issue | Depends on | Can run with | Notes |
|---|---|---|---|---|
| 1 | #21 Link data model, rules and createLink | M2 | — | Migration 0003; `src/shared/links.ts` with `linkSchema`; `body.ts`; `createLinks` with an empty feature wired into `compose.ts`; `usernamesById`; the `linksModule` lint pattern and the schema exception; `src/server/test/links.ts`; moves `admin-static.ts` |
| 2 | #39 Guarded title fetching | 1 | 4 | Only `links/fetch-title/`, `own-host.ts` and the default of `createLinks`; adds `entities`; ADR 0027 |
| 3 | #40 Link endpoints: create, read, edit, delete, expand | 1, 2 | 4 | `routes/links.ts`, `edit.ts`, `limits.ts`; the `bucket` field in `api`; moves `isUniqueViolation`; the two audit fields; matrix rows |
| 4 | #41 Link list endpoint | 1 | 2, then 3 | `routes/list.ts`, `list.ts`, `days.ts`; matrix row. Delivers `getLinkTotals` and `getLinksWithSameUrl` for stats |
| 5 | #42 Link list screen with delete confirmation | 3, 4 | — | Adds `@mantine/notifications`, `notify.ts`, `section` and the `matchPath` shell change, `OutboundLink`, the e2e link users and the `links-serial` project |
| 6 | #43 Create and edit dialogs | 5 | — | `linkForm.ts`, both dialogs |
| 7 | #44 Link detail page | 5, 6 | 8 | `LinkDetailPage`, `ShareBox`, `panels.tsx` |
| 8 | #45 Quick shorten, prefix shortening and tools | 5, 6; merges after 7 | 7 | Its flow opens the detail page, so it merges after 7 |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The parallel pairs are (2, 4), (3, 4) while 4 is still open, and (7, 8):
- In (2, 4) and (3, 4), only issue 4 touches `list.ts`, `days.ts` and `routes/list.ts`; issues 3 and 4 each add one `register` line to `feature.ts` and rows to the matrix test, so the merge conflict is two lines.
- In (7, 8), both add entries to `screens.tsx` and keys to `strings.ts`. Issue 8 merges after issue 7 because its "Open details" flow needs the detail page; the tracker dependency of #45 on #44 stays as that merge order.

## Decisions

1. **One creation path.** `createLink` applies every rule and is the only code that inserts into `links`; the API, the quick-shorten form (through the API) and the importer use it ([ADR 0004](../adr/0004-data-model-integrity.md), [ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)). The functions that need configuration are bound by `createLinks`; lookups take the `Db` first, as in M2. With a caller's transaction, every read and write of `createLink` runs in it, and the creator stored is `createdBy`, or the actor when it is a user, or `NULL` for the operator.
2. **Order of creation.** Rules, then the existing-URL lookup, then the early taken-keyword check, then the title fetch outside any transaction, then the transaction with the advisory lock, the second lookup and the insert. A refused or existing request never calls the target site ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)). With a caller's transaction nothing is fetched, because the fetch must never run inside a transaction.
3. **Duplicates and indexes.** With duplicates off, `pg_advisory_xact_lock(3, int4 of SHA-256(url_normalized))` and a lookup serialise creations and URL edits ([ADR 0004](../adr/0004-data-model-integrity.md)); advisory-lock namespace 3 belongs to links. The lookup is served by a non-unique hash index, because a B-tree cannot hold the longest URLs.
4. **Module boundary to accounts.** Links resolves creator names with `usernamesById` and never queries the `users` table. Its foreign key needs the `users` table object, which only `links/schema.ts` imports from `accounts/schema.ts` under a lint exception, so drizzle-kit loads the schema files without the application ([ADR 0002](../adr/0002-single-application-and-database.md)). `isUniqueViolation` moves to operations so that both modules share it without importing each other.
5. **Keyword collisions without errors.** Inserts use `onConflictDoNothing({ target: links.keyword })`: a lost race is a returned empty row, so random keywords retry inside one transaction or savepoint, and the constraint stays the final check ([ADR 0018](../adr/0018-random-generated-keywords.md)). Reserved draws count as attempts. Updates, which cannot use `ON CONFLICT`, catch the unique violation.
6. **Short-URL loop by host name and address.** A long URL on the host name of `PUBLIC_URL` (one trailing dot ignored) is refused whatever its scheme and port, because `http://sho.rt/x` leads back to this site through Caddy's redirect as surely as `https://sho.rt/x`; an IP-literal host that is one of the site's own addresses is refused too. This is wider than the criterion's "origin" and within its intent. `expand` keeps the exact origin, because it parses a short URL rather than guarding against one.
7. **URL acceptance and fetch ports.** Besides scheme and length, a URL must start with `http://` or `https://` and contain no whitespace, control character, backslash or bidirectional control, because the parser, browsers or readers would see such input differently from the stored text, and the stored text is what the redirect sends ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md): refused, never rewritten). The title fetch goes only to ports 80 and 443; a link on another port is created without a fetched title ([ADR 0027](../adr/0027-title-fetch-address-policy-and-pinning.md)).
8. **Normalised URL.** The parser's scheme, host (without one trailing dot) and port, and the rest of the input as given. Using the parser's whole `href` would also resolve `..`, percent-encode the path and add a slash, which the rule "path, query and fragment stay as given" forbids. An empty path counts as `/`.
9. **Creation limit.** 60 per minute per user, sessions and API keys together ([ADR 0011](../adr/0011-built-in-rate-limiting.md)), as a route limit that runs before authentication failures, the Origin check and validation. `RouteLimit` gains `bucket`, and `forRoute` keeps one limiter per bucket and refuses entries that disagree, so that `POST /links` and, in M6, `POST /links/title-preview` share one counter through the same constant.
10. **Guarded fetch with Node built-ins.** `dns.promises.Resolver` with a timeout and cancellation, `http`/`https` built from the parsed URL with a pinning `lookup`, `agent: false`, `Accept-Encoding: identity` and nothing decompressed, `TextDecoder`, and `entities` for character references; ports 80 and 443 only; the site's own addresses refused; at most 8 fetches in flight; no HTTP client library and no proxy support ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md), [ADR 0027](../adr/0027-title-fetch-address-policy-and-pinning.md)). The address policy is default-deny for IPv6 outside `2000::/3`, checks embedded IPv4 in mapped, NAT64 and 6to4 forms, and refuses IPv4-compatible and Teredo forms outright. The test seam is a constructor option that no configuration reaches.
11. **Linear text handling.** Titles are found with `indexOf`, cut to 4,096 code units before decoding, and cleaned with one linear pattern; a caller's title over 4,000 code points is refused before cleaning. No regular expression runs over a fetched page, so neither a page nor a request can make the server work more than linearly.
12. **Link ids.** `bigint` identity in `number` mode, exposed as a JSON integer and parsed from at most 15 digits, so ids are exact in JavaScript; the stats tables reference it with `bigint`.
13. **Edit semantics.** Only changed fields are written; an unchanged save writes nothing, keeps `updated_at` and logs no event. `updated_at` becomes `greatest(now, created_at)`. Clearing the title stores `NULL`; there is no title fetch on edit. The row lock is taken before the advisory lock, so edits and creations cannot deadlock. `link.updated` says whether the URL and the title changed, without their values.
14. **List queries.** All filter clauses are `AND`ed with the search's `OR` in parentheses; LIKE characters are escaped, runs of `*` merged and at most 10 wildcards allowed; day starts are computed in TypeScript for `SITE_TIMEZONE` and passed as instants; sort and order come from fixed maps; ties sort by id descending; the three reads share one repeatable-read snapshot with a 5-second statement timeout; `summary.allLinks` and `allClicks` come from `getLinkTotals()` ([ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md), [ADR 0009](../adr/0009-admin-interface.md)). No search index: the table is small enough to scan.
15. **Existing URL wins over a custom keyword.** With duplicates off, a creation whose URL exists answers 200 with that link and ignores the keyword and title of the request, as "creating a long URL that already exists creates nothing and returns the existing link" says.
16. **`isKeywordAvailable` answers `invalid` too**, besides free, taken and reserved, so the importer can tell a keyword to rename from one that is merely taken.
17. **Bookmarklet and quick shorten.** One bookmarklet that opens `/admin/new` in a new tab with `noopener`; it carries no credential, and the page's own `POST` carries the session and this site's `Origin` ([ADR 0005](../adr/0005-accounts-and-sessions.md)). Its `href` is set from code; the CSP blocks a click inside the app. The quick-shorten page never autofocuses Shorten and ignores it for 500 ms after a pre-filled form appears. The "Shorten by typing" card ships with the Tools page; the typed path works once the M4 redirect is merged, before the first release.
18. **Native date inputs.** The date filters use `type="date"` inputs, which give `YYYY-MM-DD`, need no date library and are keyboard and screen-reader accessible ([ADR 0009](../adr/0009-admin-interface.md)).
19. **Notifications.** `@mantine/notifications`: errors stay until closed (`role="alert"`), success closes after 5 seconds (`role="status"`) ([ADR 0009](../adr/0009-admin-interface.md)).
20. **Statistics slot and navigation.** A registration array in `links/panels.tsx`, the same pattern as the screen registry, so stats adds its panel without editing the detail page. The shell finds the current screen with `matchPath` and highlights its `section`.
21. **`next` keeps encoded queries.** The 401 handler writes the query of `next` with `URLSearchParams`, so quick-shorten addresses survive the sign-in round trip and `safeNext` keeps refusing a literal `//`.
22. **E2E isolation.** The `auth` project provisions one user and one key per link spec using re-authentication (counted and refunded), so the admin's sign-in budget is untouched; each spec seeds once in `beforeAll` within its user's creation budget, gives every test its own token and reads only that; no test reaches the internet; the overall totals are checked in a serial project.
23. **Admin static files move into links**, as M2 announced, without a change of behaviour; the root redirect stays there until M4's redirect takes `/`.
24. **URLs with credentials are refused** with `url_invalid` and "Addresses with a user name or password are not accepted". Credentials do not belong in a link that anyone can open, the `@` form is a common phishing disguise, and the title fetch never has to decide whether to send them. The importer reports such YOURLS links and skips them, as it does for other refused URLs.
25. **Reserved words** also hold `readyz`, `livez`, `metrics` and `static`, so later operational paths cannot collide with existing links. The list stays fixed in code.
26. **Outbound anchors and Unicode hosts.** Stored URLs become anchors only when they match `^https?://`, always with `rel="noopener noreferrer"`; a Unicode host is shown with its punycode form on the detail page, and M4's public page must do the same.
27. **Duties recorded for M4** (see "Requirements recorded for M4"): the redirect sends the ASCII form of the URL, end-to-end tests with `€` and a CJK host, and no log line holds the raw path of a prefix shortening.
28. **ADR.** [ADR 0027](../adr/0027-title-fetch-address-policy-and-pinning.md) records the title fetch's address policy, resolver, ports, connection pinning, load bound and absence of proxy support. It is accepted with this design.

## Open questions

None. The one question of the first draft, URLs with credentials, is settled by decision 24 on its recommendation.
