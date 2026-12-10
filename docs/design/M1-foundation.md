---
milestone: M1
status: accepted
date: 2026-12-10
---
# Foundation: technical design

## Scope

M1 makes the application start with one `docker compose up`, validate its configuration, migrate the database, log, answer health checks and serve the API framework that every later module builds on ([ADR 0019](../adr/0019-build-order.md)). It covers seven issues:

1. **Repository skeleton, tooling, Dockerfile, compose and CI.** Most of it is on `main` already (see "Gap left in the skeleton" below). This design lists only what remains.
2. **Configuration schema and startup sequence.**
3. **Database connection, migration runner and settings table.**
4. **Logging, request ids, audit events, error pages, security headers and health endpoint.**
5. **API framework: validation, Problem Details, authentication hook, route options.**
6. **OpenAPI document, CORS and API rate limits.**
7. **Credentials-in-URL refusal, pagination schemas and API usage log.**

Out of scope (later milestones): users, sessions, API keys and the real `authenticate` (accounts, M2); the first-run setup, `GET /api/v1/site`, the About page and the `setup.token` log line (M2); the scheduler (M4); the operator commands `migrate`, `user:reset-password` and `import-yourls` (M5); the README sections on backup and privacy (M5); the country database stage in the Dockerfile (with statistics); every business endpoint and every table other than `settings`.

**No new screens.** M1 has no admin screen, so there are no mockups. The admin start page stays as it is. The only new HTML is the generic error page: a server-rendered text page with a title, one sentence and the request id, described under Interfaces.

### Gap left in the skeleton

The platform skeleton already has the following: pnpm with one `package.json`, strict TypeScript, ESLint and Prettier, Vitest with the PostgreSQL integration pattern, Playwright with one smoke test, the multi-stage Dockerfile (`deps`, `build`, `prod-deps`, `runtime`, user `node`, `EXPOSE 3000`, `wget` health check every 30 s), `compose.yaml` with memory limits, `NODE_OPTIONS`, `shared_buffers`, log rotation and the loopback port, `compose.dev.yaml`, `compose.caddy.yaml`, the `Caddyfile`, and CI with lint, types, tests against PostgreSQL, the image build, the end-to-end job on the image and the security job. Compared with the acceptance criteria of "Repository skeleton, tooling, Dockerfile, compose and CI", these items are missing:

| # | Gap | Change |
|---|---|---|
| G1 | The image has no `shortforge` command: `CMD ["node", "dist/server/main.js"]` | Add `bin/shortforge` (`#!/bin/sh` then `exec node /app/dist/server/cli.js "$@"`), copied to `/usr/local/bin/shortforge` with mode 0755 in the `runtime` stage. Use `ENTRYPOINT ["shortforge"]` and `CMD ["serve"]`. The new `src/server/cli.ts` dispatches `serve`; issue 2 fills it in. `package.json`: `start` becomes `node dist/server/cli.js serve` and `dev` runs `tsx watch --env-file-if-exists=.env src/server/cli.ts serve`. `src/server/main.ts` is removed. |
| G2 | Compose service and volume names differ from the criteria: `app` and `db-data` instead of `shortforge` and `pgdata` | Rename them in `compose.yaml`, `compose.dev.yaml`, `compose.caddy.yaml`, the `Caddyfile`, the CI log step and the README commands. See open question 1. |
| G3 | `docker compose config` does not stop when `PUBLIC_URL` or the database password is unset | `compose.yaml` uses `${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set in .env}` in both services, and passes `PUBLIC_URL: ${PUBLIC_URL:?PUBLIC_URL must be set in .env}` to `shortforge` explicitly. `:?` also refuses an empty value. |
| G4 | `.env.example` ships `change-me` secrets and lists only `PUBLIC_URL`, `DATABASE_URL` and `LOG_LEVEL` of the eleven variables | Leave the secrets empty (`POSTGRES_PASSWORD=`; `DATABASE_URL=postgres://shortforge:@127.0.0.1:5432/shortforge`, with a comment to insert the password). List all eleven application variables with their defaults, commented out where a default exists. Drop `silent` from the `LOG_LEVEL` comment. Keep the Compose-only variables (`POSTGRES_*`, `SHORTFORGE_DOMAIN`, `SHORTFORGE_VERSION`) in a separate block. |
| G5 | `compose.caddy.yaml` keeps the application port published | Add `ports: !reset []` on `shortforge` in the override (Compose 2.24 or later, noted in the file). |
| G6 | The `Caddyfile` lacks compression and points at `app` | The site block becomes `encode zstd gzip` and `reverse_proxy shortforge:3000`. |
| G7 | CI does not check `docker compose config` | The `build` job gets one step that runs `docker compose -f compose.yaml config --quiet` three times: with a complete `.env` (must pass), then without `PUBLIC_URL`, then with an empty `POSTGRES_PASSWORD` (both must fail, and stderr must name the variable). |
| G8 | There is no folder per module and no import boundary ([ADR 0002](../adr/0002-single-application-and-database.md) asks for lint rules on imports) | Create `src/server/operations/` and `src/server/api/`, each with an `index.ts`. Add an ESLint `no-restricted-imports` rule (built in, no new plugin): a file in `src/server/<module>/` may import another module only through `../<module>/index.js`. Deep imports such as `../api/problem.js` from `operations` are refused. `src/shared` may import nothing from `src/server` or `src/web`. |
| G9 | The process time zone is not fixed | Add `ENV TZ=UTC` to the `runtime` stage. `cli.ts` also sets `process.env.TZ = 'UTC'` before anything else (see issue 2). |
| G10 | The image does not ship migrations | The `runtime` stage adds `COPY drizzle ./drizzle`. This lands with issue 3, which creates the folder. |

The end-to-end job against the image already exists. That criterion of "Logging, request ids, …" is met and only gets new specs.

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and [ADR 0003](../adr/0003-stack.md). Each module exposes only its `index.ts`.

```
bin/shortforge                      shell entry of the image (G1)
drizzle/                            committed SQL migrations and drizzle-kit metadata
drizzle.config.ts                   drizzle-kit: schema ./src/server/*/schema.ts, out ./drizzle, dialect postgresql
src/server/
  cli.ts                            entry: Node major check, TZ=UTC, runCli(argv)
  app.ts                            composition root: buildApp(options)
  admin-static.ts                   the built admin app under /admin and its shell fallback (moves to links later)
  operations/
    index.ts                        public exports (below)
    config.ts                       Zod schema of the environment, parseConfig, initConfig, getConfig
    logger.ts                       createLogger, getLogger, request log hook
    audit.ts                        audit(event, actor, fields) and its allow list
    database.ts                     createDatabase, connectWithRetry, isDatabaseUnavailable, getDb
    migrations.ts                   runMigrations (advisory lock, one transaction)
    schema.ts                       Drizzle table `settings`
    settings.ts                     settings registry and functions
    startup.ts                      runStartup (fixed order), serve, shutdown
    http/request-id.ts              X-Request-Id on every response
    http/security-headers.ts        CSP and the other headers on every response
    http/errors.ts                  catch-all error handler, not-found handler, HTML pages
    http/health.ts                  GET /healthz
    version.ts                      readVersion (moved from src/server)
  api/
    index.ts                        public exports (below)
    register.ts                     registerApi: the /api/v1 scope and its hooks
    problem.ts                      ProblemError and problem.* helpers
    auth.ts                         Authenticate type, auth hooks, the default 401 authenticator
    route-rules.ts                  onRoute checks: public-route list, schema and summary, strict input
    not-found.ts                    404 and 405 inside /api/v1
    credentials-in-url.ts           the query-string credential refusal
    rate-limit.ts                   limiters and constants
    cors.ts                         @fastify/cors options from the configuration
    openapi.ts                      @fastify/swagger set-up and GET /openapi.json
src/shared/
  problem.ts                        problemSchema (Zod), ProblemSlug
  pagination.ts                     pagedQuerySchema, pagedResponseSchema, listResponseSchema, pageInfo
  strings.ts                        the string catalogue and t(key, params)
  format.ts                         formatDateTime(date, timeZone)
```

**operations** owns the process: configuration, startup and shutdown, the database pool, migrations, the `settings` table, logging and audit events, the security headers, the catch-all error and not-found handling outside `/api/v1`, and `/healthz`. Its `index.ts` exports `getConfig`, `Config`, `getLogger`, `audit`, `AuditActor`, `getDb`, `Db`, `isDatabaseUnavailable`, `getSetting`, `setSetting`, `deleteSetting`, `t` (re-exported from shared), `readVersion`, `registerOperationsHttp` (the hooks and routes for `buildApp`) and `serve`.

**api** owns the framework under `/api/v1`: route rules, authentication hook, credential refusal, rate limits, CORS, validation and serialisation through `fastify-type-provider-zod`, Problem Details, 404 and 405, and the OpenAPI document. It owns no table and, in M1, no business route. Its `index.ts` exports `registerApi`, `problem`, `ProblemError`, `Authenticate`, `AuthContext`, `ApiFeature`, `ApiRouteConfig`, and re-exports the pagination schemas from `src/shared/pagination.ts`.

**shared** holds what the admin app also needs: the Problem schema, the pagination schemas, the string catalogue and the date formatter. It imports only `zod`.

**`app.ts`** is the composition root, not a module. `buildApp(options)` creates Fastify with the operations logger and options, calls `registerOperationsHttp`, then `admin-static`, then `registerApi`. It is the only file that knows every module.

`admin-static.ts` keeps the current static serving and shell fallback until links takes over the admin shell. M1 only moves it out of `app.ts` and hands its 404 to the catch-all not-found handler.

### Dependencies added in M1

| Package | Kind | Reason |
|---|---|---|
| `zod` (4.x) | runtime | Validation and API schema ([ADR 0003](../adr/0003-stack.md)) |
| `fastify-type-provider-zod` | runtime | Validator, serializer and OpenAPI transform ([ADR 0003](../adr/0003-stack.md)) |
| `@fastify/swagger` | runtime | OpenAPI 3.1 generation ([ADR 0003](../adr/0003-stack.md)) |
| `@fastify/rate-limit` | runtime | In-memory limits ([ADR 0011](../adr/0011-built-in-rate-limiting.md)) |
| `drizzle-orm`, `drizzle-kit` (dev) | runtime, dev | Database access and migration generation ([ADR 0003](../adr/0003-stack.md)) |
| `pino` | runtime | Fastify's built-in logger ([ADR 0003](../adr/0003-stack.md)), made a direct dependency at Fastify's own major version so that `getLogger()` exists before Fastify starts (migrations log through it) |
| `@fastify/cors` | runtime | CORS; no ADR names a library. See open question 3 |
| `@readme/openapi-parser` | dev | Validates the generated document as OpenAPI 3.1 in a test. See open question 4 |

## Diagram

```mermaid
flowchart LR
    cli([shortforge serve])
    cfg[operations: config]
    dbm[operations: database and migrations]
    set[operations: settings]
    log[operations: logger and audit]
    http[operations: request id, headers, health, catch-all]
    app[app.ts: buildApp]
    stat[admin-static]
    api[api: registerApi]
    hooks[api hooks: credentials, auth, rate limit, validation, Problem errors]
    oas([GET /api/v1/openapi.json])
    feat[feature routes: later milestones]
    authn{{authenticate: 401 stub until accounts}}
    shared[shared: problem, pagination, strings]
    pg[(PostgreSQL: settings, drizzle migrations)]
    out[(stdout JSON lines)]
    cli --> cfg --> dbm --> set --> app
    dbm --> pg
    set --> pg
    app --> http
    app --> stat
    app --> api
    api --> hooks
    hooks --> authn
    hooks --> feat
    api --> oas
    hooks --> http
    http --> log
    dbm --> log
    log --> out
    api --> shared
    http --> shared
```

## Interfaces

### Entry and startup sequence

`cli.ts`, in this order:
1. If `process.versions.node` does not start with `22.`, write `Shortforge needs Node.js 22; this is Node.js <version>.` to stderr and exit 1.
2. Set `process.env.TZ = 'UTC'`.
3. Run `runCli(process.argv.slice(2))` and exit with the code it returns. In M1 it knows only `serve`, which is also the default when no argument is given. Any other argument prints `Usage: shortforge serve` and returns 2. The other commands come in M5.

`serve()` runs `runStartup(steps)`. The step order is fixed in one array in `startup.ts`. `runStartup` takes the step implementations as a parameter so that a unit test can pass fakes and record the order:

| # | Step | M1 behaviour | Failure |
|---|---|---|---|
| 1 | `config` | `initConfig(process.env)`; then create the logger; warn if `PUBLIC_URL` is `http` on a host other than `localhost`, `127.0.0.1` or `[::1]`: `PUBLIC_URL uses http: session cookies will not be marked secure` | Plain text on stderr (no JSON, because the logger needs the configuration), exit 1 |
| 2 | `database` | `createDatabase(config.databaseUrl)`, `connectWithRetry` (10 attempts, 3 s apart), `runMigrations` | `fatal` log line, exit 1 |
| 3 | `settings` | `validateAllSettings(db)` | `fatal` log line naming the key, exit 1 |
| 4 | `setupToken` | No step in M1; M2 inserts it here | — |
| 5 | `listen` | `buildApp(...)`, then `app.listen({ port: 3000, host: '0.0.0.0' })` | `fatal`, exit 1 |
| 6 | `scheduler` | No step in M1; M4 inserts it here | — |

The steps run once per process. `serve` takes an internal `{ port }` parameter (default 3000), used only by the shutdown test. No environment variable sets the port.

**Shutdown.** The first `SIGTERM` or `SIGINT`:
1. logs `info` `shutting down`;
2. starts a 10-second timer, unref'd, that exits with 1;
3. calls `app.close()`, which stops accepting connections and waits for requests in flight (Fastify's default `return503OnClosing` and `forceCloseConnections: 'idle'`);
4. stops the scheduler (M4 step);
5. ends the pool and exits 0.

A second signal is ignored.

### Configuration (`operations/config.ts`)

One Zod schema reads exactly these eleven variables; other variables, such as `POSTGRES_*`, are ignored. Each value is trimmed first, and unset or empty means the default. `parseConfig(env)` returns `{ ok: true, config }` or `{ ok: false, message }`. `initConfig(env)` stores a deep-frozen result. `getConfig()` returns it and throws if called before `initConfig`.

| Variable | Config field and type | Rule (the text after the name in the error message) | Default |
|---|---|---|---|
| `PUBLIC_URL` | `publicUrl: string`, the origin without a trailing slash | Required. An absolute `http` or `https` URL whose path is empty or `/`, with no query, fragment, user or password. Stored as `new URL(v).origin` | none |
| `DATABASE_URL` | `databaseUrl: string` | Required. A URL with the scheme `postgres:` or `postgresql:` | none |
| `SITE_TIMEZONE` | `siteTimezone: string` | An IANA time zone the runtime knows (`new Intl.DateTimeFormat('en', { timeZone })` does not throw) | `UTC` |
| `CLICK_RETENTION_DAYS` | `clickRetentionDays: number` | Digits only, an integer from 0 to 3650 | `180` |
| `PUBLIC_STATS` | `publicStats: boolean` | `true` or `false`, any case | `true` |
| `ALLOW_DUPLICATE_URLS` | `allowDuplicateUrls: boolean` | `true` or `false`, any case (see open question 6) | `false` |
| `KEYWORD_LENGTH` | `keywordLength: number` | Digits only, an integer from 1 to 100 | `6` |
| `TRUST_PROXY` | `trustProxy: string[]` | Comma-separated IPv4 or IPv6 addresses or CIDR ranges (valid prefix length), or the single word `none` (gives `[]`). `*` and `true` are refused | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` |
| `CORS_ORIGINS` | `corsOrigins: string[]` | Comma-separated origins: each is `http` or `https` and equals its own `new URL(x).origin` (no path, no trailing slash). `*` is refused | `[]` |
| `HOME_URL` | `homeUrl: string \| undefined` | An absolute `http` or `https` URL | unset |
| `LOG_LEVEL` | `logLevel: 'fatal' \| 'error' \| 'warn' \| 'info' \| 'debug' \| 'trace'` | One of these | `info` |

**Error message.** All issues are collected and printed in one line: `Configuration error: PUBLIC_URL is required; KEYWORD_LENGTH must be an integer from 1 to 100.` Every rule text is a fixed catalogue string. No Zod default message and no value ever reaches the output.

`YOURLS_MYSQL_URL` and `YOURLS_MYSQL_PASSWORD` are not part of the schema. A unit test asserts that the schema's key set is exactly the eleven names above. That also proves there is no variable for private mode, the keyword alphabet, a flood delay, a stats switch, an outbound proxy, a reserved list, an HTTPS redirect or authentication constants. Nothing reads a configuration file or loads drop-in code.

### Strings (`shared/strings.ts`)

`catalogue` is a constant object `{ [key: string]: string }`, and `StringKey = keyof typeof catalogue`. `t(key: StringKey, params?: Record<string, string | number>): string` replaces `{name}` placeholders. It throws on an unknown key (for keys built at run time) and on a placeholder left without a parameter. The keys used in M1 are `config.error.*`, `startup.*`, `page.error.*`, `page.notFound.*` and `problem.<slug>.title` / `problem.<slug>.detail`. `formatDateTime(date, timeZone)` in `shared/format.ts` formats with `Intl.DateTimeFormat('en', { timeZone, dateStyle: 'medium', timeStyle: 'short' })`. It is the one helper the interface uses for dates. How the interface learns the zone is open question 7.

### Database (`operations/database.ts`)

```ts
export type Db = NodePgDatabase;                       // drizzle(pool), no relational schema
export interface Database {
  pool: pg.Pool;                                       // max 10, connectionTimeoutMillis 2000
  db: Db;
  check(timeoutMs?: number): Promise<void>;            // SELECT 1, rejects after timeoutMs (default 2000)
  close(): Promise<void>;
}
export function createDatabase(url: string): Database;
export function connectWithRetry(database: Database, options?: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> }): Promise<void>;
export function isDatabaseUnavailable(err: unknown): boolean;
export function getDb(): Db;                           // set by startup step 2; throws before
```

- **`connectWithRetry`** defaults to 10 attempts, 3000 ms apart. Each failed attempt logs `warn` `database not reachable (attempt n of 10)`. After the last attempt it throws a startup error: `Cannot connect to the database given by DATABASE_URL after 10 attempts.` The URL is never logged.
- **`isDatabaseUnavailable`** is true for the Node error codes `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` and `EAI_AGAIN`, for PostgreSQL SQLSTATE class `08` and codes `57P01`, `57P02` and `57P03`, for pg's connection-timeout error, and for `check()`'s own timeout.
- **Idle errors.** The pool's `error` event logs `warn` (code only) and never crashes the process.

### Migration runner (`operations/migrations.ts`)

```ts
export function runMigrations(pool: pg.Pool, options?: { folder?: string; log?: Logger }): Promise<{ applied: string[] }>;
```

The default `folder` is the repository's `drizzle/`, resolved as `new URL('../../../drizzle/', import.meta.url)`, which is the same path from `src/server/operations` and `dist/server/operations`. The runner reads the drizzle-kit output itself so that it can lock, log each file and detect foreign history (open question 2).

**Inputs.** The runner reads:
- `meta/_journal.json`: the entries with `tag` and `when`;
- each `<tag>.sql`, split on `--> statement-breakpoint`;
- the SHA-256 of each file's content.

**Algorithm.** One client, one transaction:
1. `BEGIN`, then `SELECT pg_advisory_xact_lock(1, 1)`. Advisory-lock namespace 1 belongs to operations and object 1 is the migrations. A second starting process waits here.
2. `CREATE SCHEMA IF NOT EXISTS drizzle`, then `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`. That is drizzle's own format, so `drizzle-kit` tooling still reads it.
3. Read the applied rows. If a row's `created_at` matches no journal entry, throw `Database has migrations this image does not know (created at <when>); run the newer image.` If a row matches an entry but its hash differs, throw `Migration <tag> was changed after it was applied.`
4. For each pending entry, in journal order, run its statements, insert `(hash, when)` and log `info` `{ migration: tag, durationMs }` `migration applied`.
5. `COMMIT`. On any error, `ROLLBACK` and throw `Migration <tag> failed; nothing was applied.` The cause's SQLSTATE and message are logged at `error`, never in a response.

A migration must not use statements that cannot run in a transaction, such as `CREATE INDEX CONCURRENTLY`. The schema check in CI (see Testing) keeps `drizzle/` in step with the Drizzle schema files.

### Settings (`operations/settings.ts`)

```ts
const settingSchemas = {
  site_name: z.string().trim().min(1).max(64),
  setup_token_hash: z.string().regex(/^[0-9a-f]{64}$/),
} as const;
const settingDefaults = { site_name: 'Shortforge' } as const;
export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingSchemas)[K]>;

export function getSetting<K extends SettingKey>(db: Db, key: K): Promise<SettingValue<K> | undefined>;  // stored value, else the default, else undefined
export function setSetting<K extends SettingKey>(db: Db, key: K, value: SettingValue<K>): Promise<void>;
export function deleteSetting(db: Db, key: SettingKey): Promise<boolean>;                              // true when a row was removed
export function validateAllSettings(db: Db): Promise<void>;                                           // startup step 3
```

- **Key check.** Every function first checks the key at run time: a blank key or one not in the registry throws `SettingKeyError`.
- **Value check.** `setSetting` validates with the key's schema before writing. `getSetting` validates after reading; an invalid stored value throws `SettingValueError(key)`.
- **Write.** `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`.
- **`validateAllSettings`.** It reads every row. An unknown key fails with `Setting "<key>" is not known to this version.` and an invalid value with `Setting "<key>" has an invalid value.`; neither message contains the value. A read error fails with `The settings table cannot be read.` That is a database problem, never taken as "not set up".

Both keys are registered in M1 so that startup validation is complete. Their writers (setup, the About screen) come in M2. Operations writes no other table and creates no sample data.

### Logging and audit events (`operations/logger.ts`, `operations/audit.ts`)

- **`createLogger(level)`** returns pino with `base: undefined` (no pid or hostname), ISO `timestamp` and `messageKey: 'msg'`. **`getLogger()`** returns it, for log lines outside a request.
- **Fastify set-up.** Fastify gets it through `loggerInstance`, with `disableRequestLogging: true`, `genReqId: () => randomUUID()`, `requestIdHeader: false` (an incoming `X-Request-Id` is ignored) and `requestIdLogLabel: 'requestId'`. `request.log` therefore carries `requestId`.
- **Request log line.** One `onResponse` hook writes it for every request:
  `{ requestId, method, route, status, durationMs }` with message `request`, where `route` is `request.routeOptions.url` or `null` for an unmatched path. Nothing else: no URL, query string, address, user agent, cookie, authorization header or body. Levels: `error` for 5xx, `warn` for 401, 403 and 429, `info` otherwise. `/healthz` answering 200 logs at `debug` (open question 5).
- **Error line.** The catch-all logs one `error` line for each unexpected error: `{ requestId, err }`. pino's `err` serializer gives the class, message and stack. Only the logs see this.

```ts
export interface AuditActor { id: string; username: string }
export function audit(event: string, actor: AuditActor | null, fields?: Record<string, unknown>): void;
```

`audit` writes one `info` line: `{ msg: 'audit', event, actorId, actorUsername, ...kept }`. `event` is `<subject>.<action>`, for example `link.created` or `session.login_failed`. `kept` holds only the fields whose name is on `AUDIT_FIELDS` and whose value is a string, a finite number or a boolean. Strings are cut to 200 characters. Everything else is dropped silently.

```ts
export const AUDIT_FIELDS = [
  'requestId', 'userId', 'targetUserId', 'targetUsername', 'keyId', 'keyName',
  'linkId', 'keyword', 'previousKeyword', 'count', 'reason',
  // importer
  'dryRun', 'status', 'errorCode', 'linksRead', 'linksImported', 'linksRenamed',
  'linksSkipped', 'clicksEvents', 'clicksDaily', 'clicksOrphan', 'durationMs',
] as const;
```

`username` is not on the list. A failed sign-in, `audit('session.login_failed', null, { username })`, therefore logs no username. Later milestones extend the list in this one constant. M1 emits no audit event; it ships the function and its tests.

### Request id and security headers (`operations/http/`)

- **`X-Request-Id`.** An `onSend` hook sets `X-Request-Id: <request.id>` on every response: success, error, 404, static files and redirects.
- **Security headers.** A global `onSend` hook sets these headers on every response:
  - `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'`, plus `; frame-ancestors 'none'` when the path is `/admin` or starts with `/admin/`;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: strict-origin-when-cross-origin`.

  The admin app's colour-scheme script is the external file `/admin/color-scheme.js`, so `script-src` falls back to `'self'` and no inline script is needed. Mantine's injected `<style>` elements and style attributes are covered by `'unsafe-inline'` on `style-src` ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).

### Health (`operations/http/health.ts`)

`GET /healthz` is public, has no rate limit and is not in the OpenAPI document. It calls `database.check(2000)`.

| Case | Status | Body (`application/json; charset=utf-8`) |
|---|---|---|
| Database answers | 200 | `{ "status": "ok", "version": "0.0.0", "database": "ok", "clientAddress": "203.0.113.7", "viaTrustedProxy": true }` |
| Database fails or does not answer within 2 s | 503 | `{ "status": "unavailable", "version": "0.0.0", "database": "unreachable", "clientAddress": "...", "viaTrustedProxy": false }` |
| Unexpected error | 500 | Problem Details `server-error` (catch-all) |

`clientAddress` is `request.ip`, resolved through Fastify's `trustProxy` set to `config.trustProxy` (`false` when the list is empty). `viaTrustedProxy` is `request.ip !== request.socket.remoteAddress`, meaning the address came from a trusted `X-Forwarded-For`. The address is never logged. A change of the database state is logged once: `warn` `database check failed` with the error code, and `info` `database check recovered`. This keeps the current behaviour.

### Catch-all errors and not-found outside `/api/v1` (`operations/http/errors.ts`)

The root error handler deals with every error that reaches it: everything outside `/api/v1`, and every non-`ProblemError` re-thrown by the api scope. "Problem form" means `application/problem+json` and applies when the path starts with `/api/` or is `/healthz`. Every other path gets the HTML form.

| Error | Status | Problem form | HTML form |
|---|---|---|---|
| `ProblemError` (for example a rate limit outside the API scope) | its status | its body | the generic page with its status and title |
| `isDatabaseUnavailable(err)` | 503 | `unavailable` | the generic page "Service unavailable" (redirect's own 503 page replaces it in M4) |
| Fastify client error (`code` starting `FST_`, `statusCode` 400–499) | its status | `validation` for 400, else the matching slug | the generic page with that status |
| anything else | 500 | `server-error` | the generic 500 page |

Each unexpected error (the last two rows that are 5xx) is logged once at `error` with its stack and the request id. No form carries an exception message, a stack, SQL, a path or a connection detail.

**Generic HTML page.** It is `text/html; charset=utf-8`, rendered from a fixed template string with `lang="en"`, a `<title>`, an `<h1>`, one sentence and `Request id: <code>{id}</code>`. It has a few inline style rules (allowed by `style-src 'unsafe-inline'`), no script and no external resource. The texts come from `t()`:
- 500: "Something went wrong", "Try again later.";
- 503: "Service unavailable", "Try again in a few minutes.";
- 404: "Page not found", "Check the address.".

**Root not-found handler:**
- `GET` or `HEAD` under `/admin` that is not a file returns the admin shell, as today;
- a missing admin file (`/admin/assets/…` or a known file extension) returns 404 `text/plain` `Not Found`;
- a path starting with `/api/` returns Problem `not-found`;
- any other path returns the generic 404 page. Redirect replaces this in M4.

The existing unit test that expects JSON `{ error: 'Not Found' }` changes accordingly.

### API framework (`api/`)

```ts
export interface AuthContext {
  user: { id: string; username: string };
  via: 'session' | 'key';
  sessionId?: string;
  keyId?: string;
}
/** Returns the caller, or null when no credential is present or valid. May throw problem.unauthenticated(title). */
export type Authenticate = (request: FastifyRequest) => Promise<AuthContext | null>;

export interface ApiFeature {
  name: string;                                   // OpenAPI tag, for example 'links'
  routes: FastifyPluginAsyncZod;                  // registered under /api/v1
}
export interface ApiRouteConfig {
  auth?: 'required' | 'none';                     // default 'required'
  rateLimit?: { max: number; timeWindowMs: number; key?: 'caller' | 'address' | ((request: FastifyRequest) => string) };
}
declare module 'fastify' {
  interface FastifyContextConfig extends ApiRouteConfig {}
  interface FastifyRequest { auth: AuthContext | null }   // null only on auth: 'none' routes
}

export function registerApi(app: FastifyInstance, options: {
  authenticate: Authenticate;
  features: ApiFeature[];
  config: Config;
  version: string;
}): Promise<void>;
```

In M1, `app.ts` passes `authenticate: denyAll` (`async () => null`), so every authenticated route answers 401, and `features: []`. M2 passes accounts' `authenticate`. Tests pass `stubAuthenticate`, exported from `api/auth.ts` for tests only:
- `Authorization: Bearer test-key` gives `{ user: { id: 'u1', username: 'test' }, via: 'key', keyId: 'k1' }`;
- the cookie `sf_session=test-session` gives `via: 'session', sessionId: 's1'`;
- anything else gives `null`.

**What `registerApi` installs.** Inside one scope `{ prefix: '/api/v1' }`, in this order:
1. `setValidatorCompiler(validatorCompiler)` and `setSerializerCompiler(serializerCompiler)` from `fastify-type-provider-zod`. The content-type parsers are reduced to `application/json` only (`removeAllContentTypeParsers()`, then JSON again), so `text/plain` and every other type get 415.
2. The CORS plugin (issue 6), only when `config.corsOrigins` is not empty.
3. `onRequest`: the credential refusal (issue 7).
4. `@fastify/swagger` (issue 6), then an `onRoute` hook (`route-rules.ts`). For every route of the scope except the CORS `OPTIONS *` route and Fastify's automatic `HEAD` routes, the hook does the following:
   - it throws at registration if `schema.summary` is missing or `schema.response` has no 2xx entry;
   - it throws if `config.auth === 'none'` and `METHOD path` is not in `PUBLIC_ROUTES`;
   - it throws if `schema.body` or `schema.querystring` is not a strict Zod object (`z.strictObject`);
   - it sets `schema.querystring` to `z.strictObject({})` when absent, and `schema.body` to "no body allowed" when absent;
   - it sets `bodyLimit: 65536`;
   - it adds `'4xx'` and `'5xx'` responses of `problemSchema` when not named, sets `schema.tags` to the feature name, and sets `schema.security = []` for public routes;
   - it prepends route-level `preValidation` hooks: for `auth: 'required'`: `identify` (calls `authenticate`, sets `request.auth`, or remembers the 401), then `limitCaller`, then the route's own limiter if any, then `requireAuth` (throws the remembered 401); for `auth: 'none'`: `limitPublic`, then the route's own limiter if any.
5. Each feature's `routes` in a child scope named after the feature, then `GET /openapi.json`.
6. `setNotFoundHandler` (404 or 405, see below) and `setErrorHandler` (see below).

```ts
export const PUBLIC_ROUTES = [
  'POST /session', 'GET /setup', 'POST /setup', 'GET /site',
  'GET /openapi.json', 'GET /public/stats/:keyword',
] as const;   // paths relative to /api/v1; no setting or option extends this list
```

**Request order.** The order inside `/api/v1` is:
1. request id;
2. CORS (`onRequest`);
3. credential refusal (`onRequest`);
4. body parsing: 415, 413, malformed JSON;
5. authentication (`preValidation`);
6. rate limits (`preValidation`);
7. 401 if authentication failed;
8. Zod validation;
9. handler;
10. response serialisation.

404 and 405 come from the not-found handler, which runs none of the route-level hooks, so they come before authentication. Failed authentication is counted against the caller's address before the 401 is sent.

**Problem Details (`api/problem.ts`, `shared/problem.ts`).**

```ts
export const problemSchema = z.object({
  type: z.string(),               // urn:shortforge:problem:<slug>
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  requestId: z.string(),
  errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  retryAfter: z.number().int().optional(),
}).meta({ id: 'Problem' });

export class ProblemError extends Error {
  readonly slug: ProblemSlug; readonly status: number; readonly title: string; readonly detail: string;
  readonly errors?: { field: string; message: string }[]; readonly retryAfter?: number;
  readonly headers: Record<string, string>;
}

export const problem = {
  validation(errors: { field: string; message: string }[], detail?: string): ProblemError,   // 400
  unauthenticated(title?: string): ProblemError,                                            // 401, WWW-Authenticate: Bearer
  forbidden(detail: string): ProblemError,                                                  // 403
  notFound(detail?: string): ProblemError,                                                  // 404
  methodNotAllowed(allow: string[]): ProblemError,                                          // 405, Allow
  conflict(field?: string, message?: string): ProblemError,                                 // 409, errors when field given
  payloadTooLarge(): ProblemError,                                                          // 413 (open question 8)
  unsupportedMediaType(): ProblemError,                                                     // 415
  rateLimited(retryAfterSeconds: number): ProblemError,                                     // 429, Retry-After, retryAfter
  unavailable(detail?: string): ProblemError,                                               // 503
};
```

Helpers return the error and route code writes `throw problem.notFound()`. `server-error` has no helper: only the catch-all produces it. Titles and default details come from `t('problem.<slug>.title')` and `t('problem.<slug>.detail')`. The body is `{ type, title, status, detail, requestId, errors?, retryAfter? }` with `Content-Type: application/problem+json`. Each header is set once with `reply.header`.

**API error handler.** It handles `ProblemError` and the framework's own errors, and re-throws everything else to the catch-all:

| Error | Answer |
|---|---|
| `ProblemError` | its Problem |
| `hasZodFastifySchemaValidationErrors(err)` | 400 `validation`; `errors[].field` is `<part>.<path>` (`body.url`, `query.pageSize`, `params.id`), `message` is Zod's message without the input value |
| `FST_ERR_CTP_INVALID_MEDIA_TYPE` | 415 `unsupported-media-type` |
| `FST_ERR_CTP_BODY_TOO_LARGE` | 413 (open question 8) |
| `FST_ERR_CTP_INVALID_JSON_BODY`, `FST_ERR_CTP_EMPTY_JSON_BODY` | 400 `validation`, `errors: [{ field: 'body', message: 'The body is not valid JSON' }]` |
| `isResponseSerializationError(err)` and anything else | re-thrown, so the catch-all answers 500 `server-error` (or 503 `unavailable` for a database failure) and logs it |

Response schemas are plain `z.object` (strip mode), so a field not named in the schema is dropped from the answer. Input schemas are `z.strictObject`, so an unknown body field or query parameter (for example `format=xml`) is a 400.

**404 and 405 inside `/api/v1` (`api/not-found.ts`).** The `onRoute` hook records `{ method, url }` for every route except the CORS wildcard. The not-found handler matches the request path, without its query, against the recorded patterns: `:name` becomes `[^/]+` and a trailing `*` becomes `.*`. If any pattern matches, the answer is 405 `method-not-allowed` with `Allow` (the sorted methods of the matching patterns). Otherwise it is 404 `not-found`.

### OpenAPI, CORS and rate limits (issue 6)

**OpenAPI document.** `@fastify/swagger` is registered inside the api scope, so it sees only API routes. It uses `transform: jsonSchemaTransform` and `transformObject: jsonSchemaTransformObject`, so the Zod 4 registry puts `Problem` under `components.schemas`. The base document:

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Shortforge API", "version": "<package version>" },
  "servers": [{ "url": "<PUBLIC_URL>/api/v1" }],
  "components": { "securitySchemes": {
    "bearerAuth": { "type": "http", "scheme": "bearer" },
    "cookieAuth": { "type": "apiKey", "in": "cookie", "name": "__Host-sf_session" }
  } },
  "security": [{ "bearerAuth": [] }, { "cookieAuth": [] }]
}
```

- **Cookie name.** It is `sf_session` when `PUBLIC_URL` is `http` ([ADR 0005](../adr/0005-accounts-and-sessions.md)).
- **Paths.** They are written relative to the server, so `/api/v1` is stripped in `transform`.
- **Routes.** `GET /api/v1/openapi.json` is `auth: 'none'`, tagged `api`, with the summary "The OpenAPI description of this API". It answers 200 `application/json; charset=utf-8` with the document, which is built once on the first call after `ready` and cached. Its response schema is `z.looseObject({ openapi: z.literal('3.1.0') })`, so the document passes through whole.
- **Session-only routes** (M2) will declare `security: [{ cookieAuth: [] }]`.

**CORS (`api/cors.ts`).** `@fastify/cors` is registered in the api scope only, and only when `corsOrigins` is not empty. Its options:

| Option | Value |
|---|---|
| `origin` | `(origin, cb) => cb(null, corsOrigins.includes(origin))` |
| `methods` | `['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS']` |
| `allowedHeaders` | `['Authorization', 'Content-Type']` |
| `exposedHeaders` | `['X-Request-Id', 'Retry-After']` |
| `credentials` | `false` |
| `maxAge` | `600` |
| `optionsSuccessStatus` | `204` |
| `strictPreflight` | `true` |
| `hideOptionsRoute` | `true` |

An unlisted origin gets no `Access-Control-*` header. `Vary: Origin` is on every answer of the scope.

**Rate limits (`api/rate-limit.ts`).** `@fastify/rate-limit` is registered with `global: false` and the default in-memory store. Limiters are created with `app.rateLimit(options)`. A limiter created once and reused on several routes shares one counter.

| Limiter | Created | Key | Limit |
|---|---|---|---|
| `limitCaller` | once | `key:<keyId>` or `session:<sessionId>`; `address:<request.ip>` when `identify` found no caller | `API_LIMIT` = 600 per 60 000 ms |
| `limitPublic` | once | `public:<request.ip>` | `PUBLIC_LIMIT` = 120 per 60 000 ms, shared by every `auth: 'none'` route |
| route `rateLimit` | once per route | `caller` (default): `user:<user.id>`, else address; `address`; or the route's function | the route's `max` and `timeWindowMs`, in addition to the limiter above |

All limiters use `errorResponseBuilder: (_req, ctx) => problem.rateLimited(Math.ceil(ctx.ttl / 1000))` and `addHeaders: { 'retry-after': true }` with the `x-ratelimit-*` headers turned off. That gives 429 `rate-limited` with `retryAfter` and one `Retry-After` header. `request.ip` follows `TRUST_PROXY`. The numbers are constants in `rate-limit.ts` ([ADR 0011](../adr/0011-built-in-rate-limiting.md)), not configuration.

### Credentials in the URL, pagination and usage log (issue 7)

**Credential refusal (`api/credentials-in-url.ts`).** An `onRequest` hook in the api scope parses the raw query string with `URLSearchParams`. It refuses the request if any parameter name, lowercased, is one of `api_key`, `apikey`, `key`, `token`, `access_token`, `signature`, `username` or `password`, or if any value as a whole matches `/^sf_[A-Za-z0-9_-]{43}$/`. The answer is 400 `validation` with the detail "API keys and credentials are accepted only in the Authorization header" and `errors: [{ field: 'query.<name>', message: 'Not accepted in the URL' }]`. No value is echoed. The hook runs before authentication, so `authenticate` is never called. A value that merely starts with `sf_` passes.

**Pagination (`shared/pagination.ts`).**

```ts
export const pagedQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export function pagedResponseSchema<T extends z.ZodType, E extends z.ZodRawShape = {}>(item: T, extra?: E):
  z.ZodObject<{ items: z.ZodArray<T>; page: z.ZodNumber; pageSize: z.ZodNumber; totalItems: z.ZodNumber; totalPages: z.ZodNumber } & E>;
export function listResponseSchema<T extends z.ZodType>(item: T): z.ZodObject<{ items: z.ZodArray<T> }>;
export function pageInfo(page: number, pageSize: number, totalItems: number):
  { page: number; pageSize: number; totalItems: number; totalPages: number };   // totalPages = ceil(totalItems / pageSize), 0 when none
```

- **Extending the query.** Routes add their own fields with `pagedQuerySchema.extend({ ... })`, which stays strict.
- **No random order.** The shared schemas offer no ordering at all. Each route's `sort` is a closed enum without `random`.
- **Beyond the last page.** A page past the end answers 200 with empty `items`; routes compute `offset = (page - 1) * pageSize`.

**Usage log.** The API usage log is the request log line defined above (issue 4 builds the hook with its fields; issue 7 adds the level mapping and the API log-capture tests). It never holds the query string, so a refused key is never logged.

### Screens

None. No route, component or mockup is added. The admin start page at `/admin` is unchanged, apart from receiving the security headers.

## Data

**Migration order.** M1 has one migration, `drizzle/0000_settings.sql`, generated by `drizzle-kit generate --name settings` from `src/server/operations/schema.ts`. It is the first entry of the journal, and later milestones append theirs.

```ts
// src/server/operations/schema.ts
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('settings_key_not_blank', sql`btrim(${t.key}) <> ''`)]);
```

The generated SQL is:

```sql
CREATE TABLE "settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "settings_key_not_blank" CHECK (btrim("key") <> '')
);
```

The runner itself creates `drizzle.__drizzle_migrations` (described under Interfaces). That table is not part of any migration file.

| Table | Owner | Columns | Rules |
|---|---|---|---|
| `settings` | operations | `key text` PK, `value jsonb` not null, `updated_at timestamptz` not null default `now()` | Key not blank (check). Allowed keys and value shapes are enforced by the Zod registry on every read and write. Upsert only. |
| `drizzle.__drizzle_migrations` | operations (migration runner) | `id serial` PK, `hash text`, `created_at bigint` | One row per applied migration file |

There is no personal data. The rate-limit counters live in memory only ([ADR 0011](../adr/0011-built-in-rate-limiting.md)). No stored version exists: the running version is the image's, shown by `/healthz` and `info.version`.

**Fresh and upgraded installs.** A fresh database and an upgraded one end with the same schema, because the only path to a schema change is the journal applied in order.

## Error handling and edge cases

**Two error handlers, one rule.**
- **API handler.** The handler of the `/api/v1` scope answers only `ProblemError` and the framework's own client errors (validation, 413, 415, malformed JSON). It re-throws everything else unchanged.
- **Catch-all.** The root handler of operations answers everything that reaches it. It logs unexpected errors once, maps database unavailability to 503, and chooses the Problem or HTML form by path.
- **Result.** An API caller always gets Problem Details with a `requestId`, never HTML. A request never gets two error forms, and only a `ProblemError` carries a specific message.

**Startup failures.** Each failure exits with code 1 and one message:

| Failure | Where it is written |
|---|---|
| invalid configuration | stderr, plain text, every faulty variable, no value |
| wrong Node major | stderr |
| database unreachable after 10 attempts | `fatal` line, names `DATABASE_URL`, not its value |
| unknown applied migration, changed migration, failing migration | `fatal` line naming the file or `created_at`; nothing applied |
| unknown or invalid setting, unreadable `settings` | `fatal` line naming the key, or "cannot be read" |
| port 3000 in use | `fatal` line |

**Edge cases.**
- **Concurrent starts.** Two containers starting at once serialise on `pg_advisory_xact_lock(1, 1)`. The second finds nothing pending.
- **Database outage while running.** `/healthz` answers 503 within 2 s. API routes that touch the database answer 503 `unavailable`, and pages answer the generic 503 page. The process keeps running, and the pool reconnects by itself.
- **`LOG_LEVEL=debug` or `trace`.** No log output reaches a response: logs go only to stdout, and no handler includes log or error text.
- **Unmatched paths.** For unmatched paths, `route` in the request log is `null`. The raw URL is never logged.
- **`/api/v1` paths.** `/api/v1` with nothing after it, and unknown paths under it, give 404 `not-found`. A known path with an unknown method gives 405 with `Allow`. `OPTIONS` without CORS configured is a 405 unless the path is unknown.
- **Bodies.** A body on a route without a body schema gives 400 `validation` (`body`). An empty body with `Content-Type: application/json` also gives 400 `validation`. A `GET` with a body is refused the same way.
- **Duplicated query parameters.** Repeated parameters, such as `page=1&page=2`, arrive as an array and fail validation with 400.
- **Credential refusal.** It compares names case-insensitively and values exactly. A keyword such as `sf_promo` passes, and a full key-shaped value in any parameter is refused.
- **Response schema mismatch.** A handler that returns a body failing its response schema gives 500 `server-error`. The mismatch is logged, not sent.
- **Rate limits.** A caller over 600 per minute on one key does not affect another key. An unauthenticated caller with a wrong key is counted by address, so a misconfigured `TRUST_PROXY` makes all such callers share one counter; `/healthz` shows the resolved address so the operator can check.
- **Shutdown.** A request in flight during `SIGTERM` completes if it finishes within 10 s. New connections are refused, and keep-alive requests get 503 from Fastify while closing.
- **Image without `drizzle/`.** A missing journal is a startup failure: `Migration files are missing from the image.`

## Testing approach

The levels follow [ADR 0003](../adr/0003-stack.md) and [ADR 0024](../adr/0024-ci-checks.md):
- **Unit tests** are Vitest without a database (`*.test.ts`).
- **Integration tests** are Vitest with Fastify `inject` and a real PostgreSQL (`*.integration.test.ts`). They are skipped locally without `DATABASE_URL` and fail in CI without it, as the current health test does.
- **Contract tests** check each API answer against its route's response schema and content type.
- **End-to-end tests** are Playwright on the built image under Compose.

**Shared test helpers** (`src/server/test/`):
- `createTestDatabase()` creates a database named `sf_test_<random>` through `DATABASE_URL` and drops it afterwards, so migration tests start from nothing and test files can run in parallel.
- `testConfig(overrides)` builds a valid `Config`.
- `captureLogger()` returns a pino logger writing to an in-memory array of parsed lines.
- `buildTestApp({ features, authenticate })` uses `stubAuthenticate` and `testConfig`.

**Shared fixture routes** (`src/server/api/test-routes.ts`, test-only): a `GET /things` paged list, a `POST /things` with a strict body, a `GET /things/:id` that throws `problem.notFound()`, `GET /boom` that throws a plain `Error`, `GET /leak` that returns a field missing from its schema, `GET /bad-shape` that fails its response schema, and `GET /db` that queries the database.

| Issue | Unit | Integration (PostgreSQL) | Contract and end to end |
|---|---|---|---|
| 1 Skeleton gap | ESLint boundary rule: a fixture with a deep import fails lint | — | CI: `docker compose config` with complete, missing `PUBLIC_URL` and empty `POSTGRES_PASSWORD` files; the image runs `shortforge serve` by default (the e2e job proves it); `drizzle-kit generate` followed by `git diff --exit-code drizzle` in the lint job (no schema change without its migration) |
| 2 Configuration and startup | Every variable: default, valid, invalid; unset equals empty; `PUBLIC_URL` with path, query, fragment or credentials refused; trailing slash removed; invalid `HOME_URL`; `*` in `CORS_ORIGINS` and `TRUST_PROXY`; `true` in `TRUST_PROXY`; `ALLOW_DUPLICATE_URLS` default `false`; several errors in one message; a `DATABASE_URL` password never in the message; schema key set equals the eleven names; frozen result; `http` warning; Node major check; `runStartup` order with fakes; `t()` (placeholders, unknown key throws); `formatDateTime` in a non-UTC zone | Start-and-stop: a child process runs a fixture that calls `serve({ port: 0 })` against a test database, receives `SIGTERM`, refuses new connections and exits 0 within 10 s; a request in flight completes | — |
| 3 Database, migrations, settings | `connectWithRetry` with a fake sleep (10 attempts, message); `isDatabaseUnavailable` cases; settings key checks (blank, unknown) and value validation | Fresh database migrates; second run applies nothing; two pools run `runMigrations` at once and each migration is applied once; a fixture folder whose second file fails leaves no table and no history row and names the file; a database with an extra applied row stops with the "newer image" message; a changed file stops; each file logged with `durationMs`; `getSetting` default, `setSetting` add and update (same value twice), `deleteSetting`; 20 concurrent `setSetting` calls leave one row; `validateAllSettings` with an unknown key, an invalid value and a dropped table | — |
| 4 Logging, errors, headers, health | `audit` allow list, 200-character cut, importer fields kept, `username` dropped for `session.login_failed`, non-primitive values dropped; request-log field set; security headers by path; error page template escapes the id and uses `t()` | `/healthz` 200 with version, address and `viaTrustedProxy` (with `remoteAddress` and `X-Forwarded-For` inside and outside `TRUST_PROXY`); 503 against an unreachable database within 2 s; `X-Request-Id` on success, 404, error and static file; incoming `X-Request-Id` ignored; error body id equals the header; plain `Error` outside the API gives the HTML 500 with only title and id; database unreachable gives 503 in both forms; captured logs contain no address, user agent, cookie, authorization or query string; `LOG_LEVEL=debug` leaves responses unchanged; CSP on `/admin`, `/admin/color-scheme.js` and a 404 | Playwright on the image: `/healthz` answers 200 with the image version; `/admin` loads with the CSP and `frame-ancestors 'none'` and no CSP violation in the console; an unknown page shows the generic 404 page with a request id |
| 5 API framework | `problem.*`: status, slug, URN type, members and headers for every helper; `route-rules` throws for a route without summary, without a 2xx response, with a non-strict input schema, or with `auth: 'none'` outside `PUBLIC_ROUTES`; 404 and 405 pattern matching | With `stubAuthenticate`: 401 `unauthenticated` with `WWW-Authenticate: Bearer` and `requestId`; `request.auth` set for key and cookie; with `denyAll`, every route 401; 404 and 405 (with `Allow`) without calling the authenticator; 415 for `text/plain`; 413 over 64 KB; malformed JSON 400; unknown body field and `format=xml` 400 with `errors`; `/leak` drops the extra field; `/boom` and `/bad-shape` give 500 `server-error` with id, no message, logged once with the id; `/db` against an unreachable database gives 503 `unavailable`; each error type's status class (2xx, 4xx, 5xx); each header sent once | Contract: one success (`application/json; charset=utf-8`) and one error (`application/problem+json`) of the fixture routes validated against their schemas |
| 6 OpenAPI, CORS, rate limits | — | `openapi.json` 200 without credentials, valid OpenAPI 3.1 (parser), with version, servers, both schemes, the `Problem` component, tags, `security: []` on public routes; CORS unset gives no CORS header; listed origin preflight 204 with `Max-Age: 600`, methods, headers, exposed headers, `Vary: Origin` and no `Allow-Credentials`; unlisted origin gives no CORS header; 601st call by one key gives 429 with `Retry-After` and `retryAfter`, while a second key still passes; failed authentication counted per address (`remoteAddress` and `TRUST_PROXY`); public routes share 120 per address across two fixture routes; a route `rateLimit` of 3 applies on top of 600 | Playwright: `/api/v1/openapi.json` answers 200 from the image |
| 7 Credentials in URL, pagination, usage log | `pagedQuerySchema`: defaults 1 and 25; `page=0`, `pageSize=0`, `pageSize=101`, `1.5`, `abc` refused; `pageInfo` with zero items gives `totalPages` 0 | Each refused name and a full key value in any parameter give 400 before the stub is called; `keyword=sf_promo` passes; the key never appears in the response or captured logs; fixture paged list beyond the last page gives 200 and empty `items`; log levels `info`, `warn` for 401, 403 and 429, `error` for 500 with class and stack; a request with a query string logs no query | Contract: the fixture list matches `pagedResponseSchema` |

**Browser flows** (`e2e/foundation.spec.ts`, next to the existing `admin.spec.ts`):
1. Health of the image: the version, `database: ok` and a client address.
2. The admin start page under the CSP, without a console CSP violation.
3. `GET /api/v1/openapi.json`, plus an unknown API path that answers Problem Details whose `requestId` equals `X-Request-Id`.
4. An unknown page path that shows the generic 404 page.

The stack is the CI `e2e` job's Compose stack, so these flows also prove that migrations and settings validation succeed at startup.

### Build order

| Order | Issue | Depends on | Notes |
|---|---|---|---|
| 1 | Repository skeleton, tooling, Dockerfile, compose and CI (gap G1–G9) | — | Small. `cli.ts` with `serve` delegating to the current start-up, the compose and Caddy changes, `.env.example`, the boundary lint rule, the CI compose check |
| 2 | Configuration schema and startup sequence | 1 | `config.ts`, `strings.ts`, `format.ts`, `startup.ts` with the step array, shutdown, logger creation |
| 3 | Database connection, migration runner and settings table | 2 | Adds the Drizzle dependencies, `drizzle/`, G10 and the CI schema check |
| 4 | Logging, request ids, audit events, error pages, security headers and health endpoint | 2, 3 | Needs `isDatabaseUnavailable` and `check(timeout)` from 3 |
| 5 | API framework: validation, Problem Details, authentication hook, route options | 2, 3, 4 | Re-throws to the catch-all of 4; uses the request log of 4 |
| 6 | OpenAPI document, CORS and API rate limits | 5 | Can run in parallel with 7 |
| 7 | Credentials-in-URL refusal, pagination schemas and API usage log | 5 (and 4) | Can run in parallel with 6 |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The only parallel window is 6 with 7. Both touch `register.ts`; 6 owns the swagger, CORS and limiter lines and 7 owns the `onRequest` refusal line, so their conflicts are one-line merges.

## Decisions

1. **Entry and startup.**
   - The image runs `shortforge serve` through a shell wrapper with `exec`, so Node is PID 1 and receives `SIGTERM` directly.
   - The startup order is one array in `startup.ts`. M2 and M4 insert their steps at positions 4 and 6, and no hook system or event bus is added.
   - The port stays fixed at 3000, and `serve({ port })` is an internal parameter used only by the shutdown test.
2. **Configuration.**
   - Booleans and integers are parsed from strings with digit and word checks, not `z.coerce`, so `KEYWORD_LENGTH=6.5` or `PUBLIC_STATS=1` are errors.
   - Every rule message is a catalogue string, so no Zod message can echo a value.
   - `TRUST_PROXY` becomes Fastify's `trustProxy` array directly; Fastify's `proxy-addr` already understands CIDR, so no library is added.
3. **Migrations.**
   - The runner uses the two-key advisory lock `(1, 1)`. Two-key and one-key locks do not overlap in PostgreSQL, and namespace 1 is reserved for operations, so link creation's URL-hash locks cannot collide with it.
   - The runner keeps drizzle's history table format (open question 2).
4. **Settings functions take `db` explicitly.** This keeps them testable against per-test databases. Only operations calls them; other modules call `getSiteName()` and similar functions in M2.
5. **Logging.**
   - Fastify's default request logging is turned off, and one `onResponse` hook writes the only request line. This replaces Fastify's default fields, which include the client address and URL.
   - `requestIdHeader: false` ignores client-supplied ids.
6. **Error handling.**
   - The `/api/v1` handler answers only `ProblemError` and Fastify client errors and re-throws everything else to the root catch-all, which alone logs unexpected errors and decides 500 or 503 and the Problem or HTML form.
   - The two forms are chosen by path prefix (`/api/` and `/healthz`), not by the `Accept` header.
7. **Headers in `onSend`.** Request id and security headers are set in `onSend`, not `onRequest`, so they are present on error answers, 404 answers and static files alike.
8. **Authentication.**
   - `registerApi` receives `authenticate` as a parameter. In production M1 it is `denyAll`, and tests use `stubAuthenticate`.
   - `AuthContext.user.id` is an opaque string to the framework; accounts chooses the representation behind it.
   - Authentication returns `null` for "no valid credential". It may throw its own 401 `ProblemError`, which keeps accounts' own titles.
9. **Input strictness.** Strict input is enforced at registration: routes whose body or query schema is not `z.strictObject` fail to register, and routes without one get an empty strict schema. "Unknown fields are refused" therefore holds by construction, not by review.
10. **Limiter order and sharing.**
    - Limiters run as route-level `preValidation` hooks after `identify`, so they can key by key or session, and failed authentication is counted per address before the 401.
    - One shared `limitPublic` instance gives the 120-per-minute counter shared across all public routes.
    - Route limits are separate limiters added on top, never replacing the 600.
11. **404 for pages in M1.** Unknown page paths get the generic HTML 404 page, and missing admin files get a plain-text 404, until redirect's own 404 page arrives.
12. **`admin-static.ts`.** Static serving stays where it is, only moved out of `app.ts`. Links takes it over with the admin shell, so M1 does not design it further.
13. **One request log line for everything.** API and non-API requests share the same hook and level mapping. The API usage log is that line, so no second log exists.

14. **Settled open questions.** All eight questions below were decided on their recommendation (a):
    - Compose names are `shortforge` and `pgdata`.
    - The migration runner is our own, over drizzle's files and history table ([ADR 0025](../adr/0025-migration-runner.md)).
    - CORS uses `@fastify/cors`.
    - `@readme/openapi-parser` validates the document as OpenAPI 3.1 in tests.
    - Successful health probes are logged at `debug`.
    - Invalid boolean values are refused at startup.
    - `siteTimezone` is added to `GET /api/v1/site` in M2.
    - Bodies over 64 KB get 413 with the Problem type `payload-too-large`.

## Open questions

None remain; the questions below were settled as decision 14 says, and are kept for their reasoning.

1. **Compose service and volume names (G2).**
   - (a) Rename `app` to `shortforge` and `db-data` to `pgdata`, as the skeleton's acceptance criteria and the operator documentation (`docker compose logs shortforge`) expect.
   - (b) Keep `app` and `db-data` and change the criteria and later documentation to match.

   Recommendation: (a). Nothing is released, so no installation loses its volume, and `shortforge` reads better in operator commands such as `docker compose run --rm shortforge migrate`.
2. **Migration runner.**
   - (a) A small runner of our own that reads drizzle-kit's journal and SQL files and writes drizzle's own history table, under `pg_advisory_xact_lock(1, 1)` in one transaction, with per-file logs and detection of unknown or changed migrations.
   - (b) drizzle-orm's `migrate()` wrapped in an advisory lock plus a pre-check of the history table. This gives less code, but no per-file name and duration (one line for the batch), and changed files go undetected.
   - (c) Our own runner with our own history table.

   Recommendation: (a). Only it meets the logging and the "newer image" criteria without patching Drizzle, and keeping drizzle's table format leaves the drizzle-kit tooling usable. It is about 100 lines.
3. **CORS library.** No ADR names one.
   - (a) `@fastify/cors`, the official Fastify plugin (MIT).
   - (b) A hand-written `onRequest` hook of about 40 lines in `api/cors.ts`.

   Recommendation: (a). The preflight and `Vary` rules are easy to get subtly wrong, and the plugin is maintained alongside Fastify.
4. **Validating the generated document as OpenAPI 3.1 in tests.**
   - (a) Dev dependency `@readme/openapi-parser` (MIT), which validates 3.1.
   - (b) `@apidevtools/swagger-parser`, whose 3.1 support is partial.
   - (c) No validator: structural assertions only (version, servers, schemes, `Problem`, every path has a summary and a 2xx response).

   Recommendation: (a). It is dev-only and makes the "validates as OpenAPI 3.1" criterion a real check; (c) is the fallback if the dependency is refused.
5. **Log level of successful health probes.** Docker probes `/healthz` every 30 seconds, which is 2,880 `info` lines a day per probe source against a 30 MB rotation budget.
   - (a) Log `/healthz` answering 200 at `debug`, and every other answer as usual.
   - (b) Log every request at its normal level, as the "one line per request" wording says literally.
   - (c) Do not log `/healthz` at all.

   Recommendation: (a). State changes are already logged by the health handler, and failures stay visible.
6. **Invalid boolean values.** For example `ALLOW_DUPLICATE_URLS=yes`.
   - (a) Refuse at startup like any invalid variable: only `true` or `false`, any case.
   - (b) Treat any value other than `true` as `false`.

   Recommendation: (a). It matches the rule that booleans accept `true` or `false`, avoids silently ignoring a typo, and keeps the default `false` when unset or empty.
7. **How the interface learns `SITE_TIMEZONE`.** It must format dates in the site zone, but no planned public endpoint returns the zone.
   - (a) Add `siteTimezone` to the `GET /api/v1/site` answer in M2.
   - (b) Return it from `GET /api/v1/me` for signed-in users.
   - (c) Have the API return dates already formatted.

   Recommendation: (a). It is one field, public and harmless, and the admin and public statistics pages both need it. M1 delivers `formatDateTime(date, timeZone)` and its test only.
8. **Body over 64 KB.**
   - (a) 413 with a new Problem slug `payload-too-large` and the helper `problem.payloadTooLarge()`.
   - (b) 400 `validation` with `errors: [{ field: 'body', message: 'The body is larger than 64 KB' }]`, keeping the slug list as it is.

   Recommendation: (a). 413 is the correct HTTP status, Fastify already raises it, and a client can tell "too big" from "invalid" by status alone.
