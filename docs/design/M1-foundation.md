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

Out of scope (later milestones): users, sessions, API keys and the real `authenticate` (accounts, M2); `auth: 'session'` and the `Origin` check for cookie-authenticated state changes (M2, see "Extension points for M2"); the first-run setup, `GET /api/v1/site`, the About page and the `setup.token` log line (M2); the scheduler (M4); the operator commands `migrate`, `user:reset-password` and `import-yourls` (M5); the README sections on backup and privacy (M5); the country database stage in the Dockerfile (with statistics); every business endpoint and every table other than `settings`.

**No new screens.** M1 has no admin screen, so there are no mockups. The admin start page stays as it is, and `GET /` keeps redirecting to `/admin` in M1. The only new HTML is the generic error page: a server-rendered text page with a title, one sentence and the request id, described under Interfaces.

### Gap left in the skeleton

The platform skeleton already has the following: pnpm with one `package.json`, strict TypeScript, ESLint and Prettier, Vitest with the PostgreSQL integration pattern, Playwright with one smoke test, the multi-stage Dockerfile (`deps`, `build`, `prod-deps`, `runtime`, user `node`, `EXPOSE 3000`, `wget` health check every 30 s), `compose.yaml` with memory limits, `NODE_OPTIONS`, `shared_buffers`, log rotation and the loopback port, `compose.dev.yaml`, `compose.caddy.yaml`, the `Caddyfile`, and CI with lint, types, tests against PostgreSQL, the image build, the end-to-end job on the image and the security job. Compared with the acceptance criteria of "Repository skeleton, tooling, Dockerfile, compose and CI", these items are missing:

| # | Gap | Change |
|---|---|---|
| G1 | The image has no `shortforge` command: `CMD ["node", "dist/server/main.js"]`; `engines.node` is `>=22` while the code requires Node 22 | Add `bin/shortforge` (`#!/bin/sh` then `exec node /app/dist/server/cli.js "$@"`), copied to `/usr/local/bin/shortforge` with mode 0755 in the `runtime` stage. Use `ENTRYPOINT ["shortforge"]` and `CMD ["serve"]`. The new `src/server/cli.ts` dispatches `serve`; issue 2 fills it in. `package.json`: `engines.node` becomes `22.x`; `start` becomes `node dist/server/cli.js serve`; `dev` keeps `concurrently` with both processes and only swaps the server command: `concurrently -n server,web -c blue,green "tsx watch --env-file-if-exists=.env src/server/cli.ts serve" "vite"`. `src/server/main.ts` is removed. |
| G2 | Compose service and volume names differ from the criteria: `app` and `db-data` instead of `shortforge` and `pgdata` | Rename them in `compose.yaml`, `compose.dev.yaml`, `compose.caddy.yaml` (including `depends_on`), the `Caddyfile`, the CI log step, the README commands and `docs/architecture/infrastructure.md` (the diagram node and "Read the setup token from `docker compose logs shortforge`"). |
| G3 | `docker compose config` does not stop when `PUBLIC_URL` or the database password is unset | `compose.yaml` uses `${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set in .env}` in both services, and passes `PUBLIC_URL: ${PUBLIC_URL:?PUBLIC_URL must be set in .env}` to `shortforge` explicitly. `:?` also refuses an empty value. |
| G4 | `.env.example` ships `change-me` secrets and lists only `PUBLIC_URL`, `DATABASE_URL` and `LOG_LEVEL` of the eleven variables | Leave the secrets empty (`POSTGRES_PASSWORD=`; `DATABASE_URL=postgres://shortforge:@127.0.0.1:5432/shortforge`, with a comment to insert the password). Keep the comment recommending a URL-safe password generated with `openssl rand -hex 32`, because it goes into the connection string. List all eleven application variables with their defaults, commented out where a default exists. Drop `silent` from the `LOG_LEVEL` comment. Keep the Compose-only variables (`POSTGRES_*`, `SHORTFORGE_DOMAIN`, `SHORTFORGE_VERSION`) in a separate block. The first line becomes "Copy to .env and fill in every empty value. Never commit .env." The README (both quick starts and Development) and `CONTRIBUTING.md` (Development setup) replace "set every value marked change-me" / "set the change-me values" with "fill in the empty values (`PUBLIC_URL`, `POSTGRES_PASSWORD`, and the password in `DATABASE_URL`)". |
| G5 | `compose.caddy.yaml` keeps the application port published, and the application cannot tell Caddy from any other container | Add `ports: !reset []` on `shortforge` in the override (Compose 2.24 or later, noted in the file). The override also defines a network `proxy` with a fixed subnet `10.213.0.0/29`, attaches `caddy` to `proxy` only and `shortforge` to `default` and `proxy`, gives `caddy` the fixed address `10.213.0.2` on it, and sets `TRUST_PROXY: 10.213.0.2` in `shortforge`'s `environment` (which takes precedence over `.env`), so that only Caddy, not the bridge gateway `10.213.0.1` that host processes connect from, is trusted. A comment says to change both lines together if the subnet collides with a local network. |
| G6 | The `Caddyfile` lacks compression and points at `app` | The site block becomes `encode zstd gzip` and `reverse_proxy shortforge:3000`. |
| G7 | CI does not check `docker compose config` | The `build` job gets one step with three cases (see "CI compose check" under Interfaces). Each case runs in a clean environment. |
| G8 | There is no folder per module and no import boundary ([ADR 0002](../adr/0002-single-application-and-database.md) asks for lint rules on imports) | Create `src/server/operations/` and `src/server/api/`, each with an `index.ts`. Add the import rules listed under "Import rules", with ESLint's built-in `no-restricted-imports` and `no-restricted-properties` (no new plugin). |
| G9 | The process time zone is not fixed | Add `ENV TZ=UTC` to the `runtime` stage. `cli.ts` also sets `process.env.TZ = 'UTC'` before anything else (see issue 2). |
| G10 | The image does not ship migrations | The `runtime` stage adds `COPY drizzle ./drizzle`. This lands with issue 3, which creates the folder. |
| G11 | Test code would reach the build output | `tsconfig.server.build.json` excludes `src/**/*.test.ts` and `src/server/test/**`. `.dockerignore` adds `src/**/*.test.ts` and `src/server/test`. The CI `build` job checks the built image: `docker run --rm --entrypoint sh shortforge:ci -c 'test ! -e /app/dist/server/test'`. |

The end-to-end job against the image already exists. That criterion of "Logging, request ids, …" is met and only gets new specs.

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and [ADR 0003](../adr/0003-stack.md). Each module exposes only its `index.ts`.

```
bin/shortforge                      shell entry of the image (G1)
drizzle/                            committed SQL migrations and drizzle-kit metadata
drizzle.config.ts                   drizzle-kit: schema ./src/server/*/schema.ts, out ./drizzle, dialect postgresql
src/server/
  cli.ts                            entry: Node major check, TZ=UTC, runCli(argv); composition root of serve
  app.ts                            composition root: AppOptions, buildApp(options)
  admin-static.ts                   GET / redirect, the built admin app under /admin and its shell fallback (moves to links later)
  operations/
    index.ts                        public exports (below)
    config.ts                       Zod schema of the environment, parseConfig, initConfig, getConfig
    logger.ts                       createLogger, setLogger, getLogger, serializers, request log hook
    audit.ts                        audit(event, actor, fields) and its allow list
    database.ts                     createDatabase, connectWithRetry, isDatabaseUnavailable, setDb, getDb
    migrations.ts                   runMigrations (advisory lock, lock timeout, one transaction)
    schema.ts                       Drizzle table `settings`
    settings.ts                     settings registry and functions
    startup.ts                      runStartup (fixed order), serve, shutdown, signal handling
    version.ts                      readVersion (moved from src/server)
    http/register.ts                registerOperationsHttp: the root hooks and routes
    http/address.ts                 normaliseAddress, addressKey, createTrustCheck
    http/request-id.ts              X-Request-Id on every response
    http/security-headers.ts        CSP, HSTS and the other headers on every response
    http/errors.ts                  catch-all error handler, not-found handler
    http/error-page.ts              renderErrorPage: the generic HTML page
    http/health.ts                  GET /healthz with its shared check
  api/
    index.ts                        public exports (below)
    register.ts                     registerApi: the /api/v1 scope, its hooks and registerFeature
    auth.ts                         Authenticate type, auth hooks, denyAll
    route-rules.ts                  onRoute checks per feature: public-route list, schema and summary, strict input, limits
    not-found.ts                    404 and 405 inside /api/v1
    credentials-in-url.ts           the query-string credential refusal
    no-body.ts                      body refusal on GET/HEAD (onRequest) and on body-less routes (preValidation)
    rate-limit.ts                   limiters, constants and key functions
    cors.ts                         @fastify/cors options from the configuration
    openapi.ts                      @fastify/swagger set-up and GET /openapi.json
  test/                             test-only helpers and fixtures (never built, never in the image)
    database.ts                     createTestDatabase
    config.ts                       testConfig
    logger.ts                       captureLogger
    app.ts                          buildTestApp
    auth.ts                         stubAuthenticate
    fixture-routes.ts               fixtureFeature, fixturePublicFeature
    serve-fixture.ts                child-process entry for the start-and-stop tests
src/shared/
  problem.ts                        PROBLEM_SLUGS, ProblemSlug, problemSchema (Zod), ProblemError, problem.* helpers
  pagination.ts                     pagedQuerySchema, pagedResponseSchema, listResponseSchema, pageInfo
  strings.ts                        the string catalogue and t(key, params)
  format.ts                         formatDateTime(date, timeZone)
```

**operations** owns the process: configuration, startup and shutdown, the database pool, migrations, the `settings` table, logging and audit events, the security headers, the catch-all error and not-found handling outside `/api/v1`, and `/healthz`. Its `index.ts` exports `getConfig`, `parseConfig`, `Config`, `createLogger`, `setLogger`, `getLogger`, `Logger`, `audit`, `AuditActor`, `createDatabase`, `Database`, `getDb`, `Db`, `isDatabaseUnavailable`, `runMigrations`, `getSetting`, `setSetting`, `deleteSetting`, `t` (re-exported from shared), `readVersion`, `normaliseAddress`, `addressKey`, `registerOperationsHttp`, `serve` and `ServeOptions`.

**api** owns the framework under `/api/v1`: route rules, authentication hook, credential refusal, body refusal, rate limits, CORS, validation and serialisation through `fastify-type-provider-zod`, the API error handler, 404 and 405, and the OpenAPI document. It owns no table and, in M1, no business route. Its `index.ts` exports `registerApi`, `denyAll`, `PUBLIC_ROUTES`, `Authenticate`, `AuthContext`, `ApiFeature`, `ApiRouteConfig`, `RouteLimit`, and re-exports the pagination schemas from `src/shared/pagination.ts`.

**shared** holds what the admin app also needs: the Problem slugs, schema, error class and helpers, the pagination schemas, the string catalogue and the date formatter. It imports only `zod` and other `src/shared` files, so the admin app can import it.

**`app.ts`** is the composition root, not a module. `buildApp(options)` creates Fastify with the given logger, calls `registerOperationsHttp`, then `admin-static`, then `registerApi`. **`cli.ts`** is the second composition root: it gives `serve` the function that builds the production app.

`admin-static.ts` keeps the current static serving, the shell fallback and the `GET /` redirect to `/admin` until links takes over the admin shell. M1 only moves it out of `app.ts` and hands its 404 to the catch-all not-found handler.

### Import rules

There is no import cycle. Who imports what:

| File | May import | Never imports |
|---|---|---|
| `src/shared/**` | `zod`, other `src/shared` files | `src/server`, `src/web` |
| `src/server/operations/**` | `src/shared`, its own files, `fastify`, `pg`, `drizzle-orm`, `pino` | `src/server/api`, `src/server/app.ts`, `src/server/cli.ts`, `src/server/test` |
| `src/server/api/**` | `src/shared`, its own files, `../operations/index.js` | deep paths of `operations`, `app.ts`, `cli.ts`, `src/server/test` |
| `src/server/app.ts`, `admin-static.ts` | `./operations/index.js`, `./api/index.js`, `src/shared` | deep module paths, `src/server/test` |
| `src/server/cli.ts` | `./operations/index.js`, `./api/index.js`, `./app.js` | deep module paths, `src/server/test` |
| `src/server/test/**` | `../operations/index.js`, `../api/index.js`, `../app.js`, `src/shared` | deep module paths |
| `*.test.ts` inside a module | its own module's files, other modules through `index.js`, `src/server/test` | deep paths of other modules |
| `src/web/**` | `src/shared` | `src/server` |

ESLint encodes this with `no-restricted-imports` patterns per file group:
- **Module boundary.** A file in `src/server/<module>/` may import another module only through `../<module>/index.js`; `src/server/test/` counts as a module for this rule. Deep imports such as `../operations/database.js` from `api` are refused.
- **No cycle.** Files in `src/server/operations/` may not import `api`, `app` or `cli` at all.
- **Test code stays out of production.** Every file under `src/` refuses imports matching `**/test/*` and `**/test/**`. The exemption is exactly `src/**/*.test.ts` and `src/server/test/**`; nothing else may import test code. Together with G11 this keeps `stubAuthenticate` and the fixture routes out of the build and the image.
- **No request-derived origin.** `no-restricted-properties` refuses `request.protocol`, `request.host`, `request.hostname` and the same on `req` in `src/server/**`. `config.publicUrl` is the only source of the site's own scheme and host ([ADR 0010](../adr/0010-container-deployment-and-configuration.md)).
- **No raw replies.** `no-restricted-properties` refuses `reply.hijack` and `reply.raw` in `src/server/**`, so every answer goes through the `onSend` hooks (see "Responses that skip `onSend`").

A lint fixture test runs ESLint on small in-memory files and proves each rule fires: a deep import, an `operations` file importing `api`, a production file importing `../test/auth.js`, `request.hostname` and `reply.hijack()`.

### Dependencies added in M1

| Package | Kind | Reason |
|---|---|---|
| `zod` (4.x) | runtime | Validation and API schema ([ADR 0003](../adr/0003-stack.md)) |
| `fastify-type-provider-zod` | runtime | Validator, serializer and OpenAPI transform ([ADR 0003](../adr/0003-stack.md)) |
| `@fastify/swagger` | runtime | OpenAPI 3.1 generation ([ADR 0003](../adr/0003-stack.md)) |
| `@fastify/rate-limit` | runtime | In-memory limits ([ADR 0011](../adr/0011-built-in-rate-limiting.md)) |
| `drizzle-orm`, `drizzle-kit` (dev) | runtime, dev | Database access and migration generation ([ADR 0003](../adr/0003-stack.md)) |
| `pino` | runtime | Fastify's built-in logger ([ADR 0003](../adr/0003-stack.md)), made a direct dependency at Fastify's own major version so that `getLogger()` exists before Fastify starts (migrations log through it) |
| `@fastify/cors` | runtime | CORS (decision 14) |
| `@readme/openapi-parser` | dev | Validates the generated document as OpenAPI 3.1 in a test (decision 14) |

## Diagram

```mermaid
flowchart LR
    cli([shortforge serve])
    cfg[operations: config]
    dbm[operations: database and migrations]
    set[operations: settings]
    log[operations: logger, serializers and audit]
    http[operations: request id, headers, health, catch-all]
    app[app.ts: buildApp]
    stat[admin-static]
    api[api: registerApi]
    hooks[api hooks: address limit, credentials, body refusal, auth, rate limits, validation, Problem errors]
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

`serve` lives in `operations/startup.ts` and does not import `app.ts` or `api`; `cli.ts` passes the app factory in:

```ts
export interface ServeOptions {
  port?: number;   // default 3000; only the start-and-stop tests pass 0
  createApp(deps: { config: Config; logger: Logger; database: Database; version: string }): Promise<FastifyInstance>;
}
/** Resolves with the process exit code once the server has stopped or startup has failed. */
export function serve(options: ServeOptions): Promise<number>;
```

`cli.ts` calls `serve({ createApp: (deps) => buildApp({ ...deps, authenticate: denyAll, features: [] }) })`. `buildApp`'s default `webRoot` is the built admin app next to the server, `new URL('../web/', import.meta.url)` from `app.ts`, as today.

`serve` first installs the signal handlers (see "Signals and shutdown"), then runs `runStartup(steps, signal)`. The step order is fixed in one array in `startup.ts`. `runStartup` takes the step implementations as a parameter so that a unit test can pass fakes and record the order; each step receives the `AbortSignal` that the signal handlers abort:

| # | Step | M1 behaviour | Failure |
|---|---|---|---|
| 1 | `config` | `initConfig(process.env)`; then `setLogger(createLogger(config.logLevel))`; warn if `PUBLIC_URL` is `http` on a host other than `localhost`, `127.0.0.1` or `[::1]`: `PUBLIC_URL uses http: session cookies will not be marked secure` | Plain text on stderr (no JSON, because the logger needs the configuration), exit 1 |
| 2 | `database` | `createDatabase(config.databaseUrl)`, `setDb(database.db)`, `connectWithRetry(database, { signal })`, `runMigrations(database.pool, { signal })` | `fatal` log line, exit 1 |
| 3 | `settings` | `validateAllSettings(db)` | `fatal` log line naming the key, exit 1 |
| 4 | `setupToken` | No step in M1; M2 inserts it here | — |
| 5 | `listen` | `createApp(...)`, then `app.listen({ port, host: '0.0.0.0' })` | `fatal`, exit 1 |
| 6 | `scheduler` | No step in M1; M4 inserts it here | — |

The steps run once per process. No environment variable sets the port.

**Globals and dependencies.** `buildApp` and everything it registers receive their dependencies through `AppOptions` and never call `getConfig`, `getLogger` or `getDb`. The three globals are set by the startup steps (`initConfig`, `setLogger`, `setDb`) and are read only by code that runs outside the app's dependency chain: the startup steps themselves, `audit` (which logs through `getLogger()`), `runMigrations`' default `log`, and in later milestones the CLI commands and the scheduler. Each getter throws if called before its setter. Later feature modules receive what they need through their `ApiFeature` factory; their designs say so.

```ts
// src/server/app.ts
export interface AppOptions {
  config: Config;
  logger: Logger;                      // given to Fastify as loggerInstance
  database: Pick<Database, 'check'>;   // used by /healthz
  version: string;                     // shown by /healthz and the OpenAPI document
  authenticate: Authenticate;          // denyAll in M1 production
  features: ApiFeature[];              // [] in M1 production
  webRoot?: string;                    // built admin app; /admin is not served when the folder is missing
}
export function buildApp(options: AppOptions): Promise<FastifyInstance>;
```

**Hook scope.** `registerOperationsHttp(app, { config, database, version })` is a plain function called with the root instance, never through `app.register`, so its hooks (`onSend` for the request id and the security headers, `onResponse` for the request log), its error handler and its not-found handler sit on the root and cover every scope: the admin static files, `/healthz`, `/api/v1` and every feature scope inside it. `buildApp` calls it before registering any plugin. `registerApi` is the only encapsulated scope (`app.register(apiPlugin, { prefix: '/api/v1' })`); its own hooks cover only `/api/v1`.

### Signals and shutdown

`serve` installs `SIGTERM` and `SIGINT` handlers as its very first action, before step 1. The first signal aborts the startup `AbortController`; a second signal is ignored. What happens depends on how far startup got:

**Before `listen` has started** (steps 1 to 3):
1. log `info` `startup stopped by signal` (or nothing, if the logger does not exist yet);
2. start the 8-second timer described below;
3. `connectWithRetry` stops at once: its sleep rejects on the signal and no further attempt is made;
4. `runMigrations` checks the signal before each statement and before `COMMIT`. If aborted, it issues `ROLLBACK` and throws `StartupAborted`, so nothing is applied. A statement already running finishes first; if the timer fires during it, the process exits, the connection closes and PostgreSQL rolls the open transaction back by itself;
5. end the pool, if one exists;
6. exit with `128 + signal number` (143 for `SIGTERM`, 130 for `SIGINT`).

**Once `listen` has started** (step 5 onwards):
1. log `info` `shutting down`;
2. start an 8-second timer, unref'd, that exits with 1;
3. call `app.close()`, which stops accepting connections and waits for requests in flight (Fastify's default `return503OnClosing` and `forceCloseConnections: 'idle'`);
4. stop the scheduler (M4 step);
5. end the pool and exit 0.

**Timer and Docker.** Docker sends `SIGKILL` 10 seconds after `SIGTERM` by default (`docker stop`, `docker compose down`). The application's own timer is 8 seconds, so it always ends by itself first, without a change to the compose files and also under plain `docker run`.

### Configuration (`operations/config.ts`)

One Zod schema reads exactly these eleven variables; other variables, such as `POSTGRES_*`, are ignored. Each value is trimmed first, and unset or empty means the default. `parseConfig(env)` returns `{ ok: true, config }` or `{ ok: false, message }`. `initConfig(env)` stores a deep-frozen result. `getConfig()` returns it and throws if called before `initConfig`.

| Variable | Config field and type | Rule (the text after the name in the error message) | Default |
|---|---|---|---|
| `PUBLIC_URL` | `publicUrl: string`, the origin without a trailing slash | Required. An absolute `http` or `https` URL whose path is empty or `/`, with no query, fragment, user or password. Stored as `new URL(v).origin` | none |
| `DATABASE_URL` | `databaseUrl: string` | Required. A URL with the scheme `postgres:` or `postgresql:` | none |
| `SITE_TIMEZONE` | `siteTimezone: string` | An IANA time zone the runtime knows (`new Intl.DateTimeFormat('en', { timeZone })` does not throw) | `UTC` |
| `CLICK_RETENTION_DAYS` | `clickRetentionDays: number` | Digits only, an integer from 0 to 3650 | `180` |
| `PUBLIC_STATS` | `publicStats: boolean` | `true` or `false`, any case | `true` |
| `ALLOW_DUPLICATE_URLS` | `allowDuplicateUrls: boolean` | `true` or `false`, any case | `false` |
| `KEYWORD_LENGTH` | `keywordLength: number` | Digits only, an integer from 1 to 100 | `6` |
| `TRUST_PROXY` | `trustProxy: string[]` | Comma-separated IPv4 or IPv6 addresses or CIDR ranges (valid prefix length), or the single word `none` (gives `[]`). `*` and `true` are refused | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` (amendment, [ADR 0032](../adr/0032-trust-proxy-defaults-to-none.md): unset or empty now means `none`, no proxy trusted) |
| `CORS_ORIGINS` | `corsOrigins: string[]` | Comma-separated origins: each is `http` or `https` and equals its own `new URL(x).origin` (no path, no trailing slash). `*` is refused | `[]` |
| `HOME_URL` | `homeUrl: string \| undefined` | An absolute `http` or `https` URL | unset |
| `LOG_LEVEL` | `logLevel: 'fatal' \| 'error' \| 'warn' \| 'info' \| 'debug' \| 'trace'` | One of these | `info` |

**Error message.** All issues are collected and printed in one line: `Configuration error: PUBLIC_URL is required; KEYWORD_LENGTH must be an integer from 1 to 100.` Every rule text is a fixed catalogue string. No Zod default message and no value ever reaches the output.

`YOURLS_MYSQL_URL` and `YOURLS_MYSQL_PASSWORD` are not part of the schema. A unit test asserts that the schema's key set is exactly the eleven names above. That also proves there is no variable for private mode, the keyword alphabet, a flood delay, a stats switch, an outbound proxy, a reserved list, an HTTPS redirect or authentication constants. Nothing reads a configuration file or loads drop-in code.

### Strings (`shared/strings.ts`)

`catalogue` is a constant object `{ [key: string]: string }`, and `StringKey = keyof typeof catalogue`. `t(key: StringKey, params?: Record<string, string | number>): string` replaces `{name}` placeholders. It throws on an unknown key (for keys built at run time) and on a placeholder left without a parameter. The keys used in M1 are `config.error.*`, `startup.*`, `page.error.*`, `page.notFound.*` and `problem.<slug>.title` / `problem.<slug>.detail`. `formatDateTime(date, timeZone)` in `shared/format.ts` formats with `Intl.DateTimeFormat('en', { timeZone, dateStyle: 'medium', timeStyle: 'short' })`. It is the one helper the interface uses for dates; the zone reaches the interface through `GET /api/v1/site` in M2 (decision 14).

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
export function connectWithRetry(database: Database, options?: { attempts?: number; delayMs?: number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal }): Promise<void>;
export function isDatabaseUnavailable(err: unknown): boolean;
export function setDb(db: Db): void;                   // startup step 2
export function getDb(): Db;                           // throws before setDb
```

- **`connectWithRetry`** defaults to 10 attempts, 3000 ms apart. Each failed attempt logs `warn` `database not reachable (attempt n of 10)`. After the last attempt it throws a startup error: `Cannot connect to the database given by DATABASE_URL after 10 attempts.` The URL is never logged. An aborted `signal` ends the wait and the loop with `StartupAborted`.
- **`isDatabaseUnavailable`** walks the error and its `cause` chain (at most 10 levels, stopping at a cycle), because drizzle wraps driver errors in its own query error. It is true when any error in the chain has one of the Node error codes `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` or `EAI_AGAIN`, a PostgreSQL SQLSTATE of class `08` or `57P01`, `57P02` or `57P03`, or is pg's connection-timeout error or `check()`'s own timeout.
- **Idle errors.** The pool's `error` event logs `warn` (through the `err` serializer, so code only) and never crashes the process.

### Migration runner (`operations/migrations.ts`)

```ts
export function runMigrations(pool: pg.Pool, options?: { folder?: string; log?: Logger; signal?: AbortSignal }): Promise<{ applied: string[] }>;
```

The default `folder` is the repository's `drizzle/`, resolved as `new URL('../../../drizzle/', import.meta.url)`, which is the same path from `src/server/operations` and `dist/server/operations`. The runner reads the drizzle-kit output itself so that it can lock, log each file and detect foreign history ([ADR 0025](../adr/0025-migration-runner.md)).

**Inputs.** The runner reads:
- `meta/_journal.json`: the entries with `tag` and `when`;
- each `<tag>.sql`, split on `--> statement-breakpoint`;
- the SHA-256 of each file's content.

**Algorithm.** One client, one transaction:
1. `BEGIN`, `SET LOCAL lock_timeout = '5min'`, then `SELECT pg_advisory_xact_lock(1, 1)`. Advisory-lock namespace 1 belongs to operations and object 1 is the migrations. A second starting process waits here, for at most 5 minutes. A lock timeout (SQLSTATE `55P03`), here or on any later statement of the transaction, ends with `ROLLBACK` and the startup error `Migrations waited 5 minutes for a database lock held by another process; stop that process and start again.`
2. `CREATE SCHEMA IF NOT EXISTS drizzle`, then `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`. That is drizzle's own format, so `drizzle-kit` tooling still reads it.
3. Read the applied rows. pg returns `bigint` as a string, so `created_at` is converted with `Number()` and compared with the journal's `when` (a millisecond timestamp, a safe integer); a value that is not a safe integer counts as unknown. If a row matches no journal entry, throw `Database has migrations this image does not know (created at <when>); run the newer image.` If a row matches an entry but its hash differs, throw `Migration <tag> was changed after it was applied.`
4. For each pending entry, in journal order: before each statement, check the signal; run the statement; then insert `(hash, when)` and log `info` `{ migration: tag, durationMs }` `migration applied`.
5. Check the signal, then `COMMIT`.

**Errors.** Every error issues `ROLLBACK` first. Only an error raised by a statement of a migration file in step 4 is wrapped: `Migration <tag> failed; nothing was applied.`, with the original error as `cause`, logged at `error` through the `err` serializer (class, SQLSTATE, constraint, stack; no database message), never in a response. The errors of steps 1 to 3, the lock timeout and `StartupAborted` propagate with their own message, unwrapped.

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

- **`createLogger(level, destination?)`** returns pino with `base: undefined` (no pid or hostname), ISO `timestamp`, `messageKey: 'msg'` and the three serializers below. `destination` defaults to stdout; test helpers pass an in-memory stream. **`setLogger`** stores it and **`getLogger()`** returns it, for log lines outside a request.
- **Fastify set-up.** `buildApp` passes `options.logger` as `loggerInstance`, with `disableRequestLogging: true`, `genReqId: () => randomUUID()`, `requestIdHeader: false` (an incoming `X-Request-Id` is ignored) and `requestIdLogLabel: 'requestId'`. `request.log` therefore carries `requestId`.
- **Request log line.** One `onResponse` hook writes it for every request:
  `{ requestId, method, route, status, durationMs }` with message `request`, where `route` is `request.routeOptions.url` or `null` for an unmatched path. Nothing else: no URL, query string, address, user agent, cookie, authorization header or body. Levels: `error` for 5xx, `warn` for 401, 403 and 429, `info` otherwise. `/healthz` answering 200 logs at `debug` (decision 14).
- **Error line.** The catch-all logs one `error` line for each unexpected error: `{ requestId, err }`. Only the logs see this.

**Serializers.** They are set on the pino instance, so they apply to every line, including the lines Fastify writes by itself (its fallback error handler logs `{ req, res, err }`):

| Key | Output |
|---|---|
| `err` | `{ type, code?, constraint?, message?, stack, cause? }`. `type` is the class name; `code` is a Node error code or SQLSTATE; `constraint` is the constraint name when present. `message` is kept only for an error that is not a database error. A database error is one that has a `severity` or `sqlState`-shaped `code` (five characters), or a `query` or `params` property (drizzle's query error, whose message holds the SQL and the parameters). For a database error, `stack` is rebuilt as the class name followed only by the lines that match `/^\s+at /`: the message, which for drizzle's query error spans several lines (`Failed query: …` and `params: …`, and the SQL may hold newlines), is never kept (a unit case covers a multi-line message). `cause` is serialised by the same rules, at most 5 levels. `detail`, `hint`, `where`, `schema`, `table`, `column`, `query`, `params`, `internalQuery` and every other property are never written. |
| `req` | `{ method, route }`, `route` being `routeOptions.url` or `null`. No URL, address, headers or query. |
| `msg` | Serializers never see the message text, so two rules close that path. Every error log call in the project passes a fixed message string (`logger.error({ err }, 'request failed')`, never `logger.error(err)` or `err.message` as the message). And a pino `hooks.logMethod` replaces `msg` with the error's class name whenever the logged object carries a database error (as defined in the `err` row) and `msg` is empty or equals that error's message: this covers pino's own `msg = err.message` default and Fastify's fallback handler, which logs `({ req, res, err }, error.message)`. Unit tests: `logger.error(pgShapedError)` and `logger.error({ err }, err.message)` both leave the message out. |
| `res` | `{ status }` only. |

```ts
export interface AuditActor { id: string; username: string }
export function audit(event: string, actor: AuditActor | null, fields?: Record<string, unknown>): void;
```

`audit` writes one `info` line through `getLogger()`: `{ msg: 'audit', event, actorId, actorUsername, ...kept }`. With a `null` actor, `actorId` and `actorUsername` are left out of the line (not written as `null`). `event` is `<subject>.<action>`, for example `link.created` or `session.login_failed`. `kept` holds only the fields whose name is on `AUDIT_FIELDS` and whose value is a string, a finite number or a boolean. Strings are cut to 200 characters. Everything else is dropped silently.

```ts
export const AUDIT_FIELDS = [
  'requestId', 'userId', 'targetUserId', 'targetUsername', 'keyId', 'keyName',
  'linkId', 'keyword', 'previousKeyword', 'count', 'reason',
  // importer
  'dryRun', 'status', 'errorCode', 'linksRead', 'linksImported', 'linksRenamed',
  'linksSkipped', 'clicksEvents', 'clicksDaily', 'clicksOrphan', 'durationMs',
] as const;
```

`username` is not on the list. A failed sign-in, `audit('session.login_failed', null, { username })`, therefore logs no username and no actor. Later milestones extend the list in this one constant. M1 emits no audit event; it ships the function and its tests.

### Request id and security headers (`operations/http/`)

- **`X-Request-Id`.** A root `onSend` hook sets `X-Request-Id: <request.id>` on every response: success, error, 404, static files and redirects.
- **Security headers.** A root `onSend` hook sets these headers on every response:
  - `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; object-src 'none'`, plus `; frame-ancestors 'none'` when the path is `/admin` or starts with `/admin/`. The three added directives are stricter than [ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)'s baseline and within its intent;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: strict-origin-when-cross-origin`;
  - `Strict-Transport-Security: max-age=31536000` when `PUBLIC_URL` is `https` (no `includeSubDomains`, no `preload`, because the operator's other subdomains are not ours to commit). The application sends it, not the `Caddyfile`, so it holds behind any proxy.

  The admin app's colour-scheme script is the external file `/admin/color-scheme.js`, so `script-src` falls back to `'self'` and no inline script is needed. Mantine's injected `<style>` elements and style attributes are covered by `'unsafe-inline'` on `style-src` ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).

**Responses that skip `onSend`.** These are the known exceptions; they carry no request id and no security headers, and no body of ours:
- Node's `clientError` answers to malformed HTTP (for example 400 for a broken request line, 431 for oversized headers), written to the socket before Fastify builds a request;
- Fastify's 503 to a request arriving on a kept-alive connection while the server closes (`return503OnClosing`).

Every other answer goes through `onSend`. Route code must not use `reply.hijack()` or write to `reply.raw` (lint rule above). `buildApp` sets Fastify's constructor option `frameworkErrors` so that its bad-URL and constraint errors (`FST_ERR_BAD_URL`, `FST_ERR_ASYNC_CONSTRAINT`) never get Fastify's raw answer, which echoes the path. Fastify builds the request and reply for these errors on a separate context that may not carry the root error handler or the root `onSend` and `onResponse` hooks, so `frameworkErrors` does not rely on `reply.send(error)` being routed: it calls the catch-all's responder directly (the same function the root error handler uses, choosing the Problem or HTML form by path), applies the request-id and security headers through the same function the `onSend` hooks use, and writes the request log line itself. The `/%zz` and `/api/v1/%zz` tests assert the status, the form, `X-Request-Id`, the CSP header and one request log line.

### Timeouts

`buildApp` sets `requestTimeout: 30_000`, `headersTimeout: 30_000` (never above the request timeout), `connectionTimeout: 60_000` and `keepAliveTimeout: 75_000`. These limits are the application's own; Caddy's `read_body 30s` is independent of them.

**Rule: the proxy's idle timeout towards the application is shorter than the application's `keepAliveTimeout`.** Otherwise the proxy reuses a connection that the application has just closed, and a POST fails with a 502. The `Caddyfile` sets `keepalive 60s` on the upstream transport; for another proxy, nginx `keepalive_timeout` and the 60 s default of an AWS load balancer fit.

Caddy's access log is off. The `Caddyfile`'s global `log` filters Caddy's own lines (errors, TLS): client addresses are masked to IPv4 /16 and IPv6 /32 (`request>remote_ip`, `request>client_ip`, `remote_ip`, `remote`), the query is cut from `request>uri` and `request>headers` is deleted. `debug` must stay off, because it writes raw addresses into message text, and a site-level `log` block must repeat the same `format filter`. CI runs the shipped Caddyfile against the pinned image with no upstream and checks that the 502 error line holds the path only.

### Client address (`operations/http/address.ts`)

```ts
export function normaliseAddress(ip: string): string;   // '::ffff:203.0.113.7' -> '203.0.113.7'; IPv6 lowercased and compressed; anything not an IP -> 'unknown'
export function addressKey(ip: string): string;         // IPv4 -> the address; IPv6 -> its /64, e.g. '2001:db8:1:2::/64'
export function createTrustCheck(trustProxy: string[]): (peer: string) => boolean;   // node:net BlockList of the TRUST_PROXY entries
```

`request.ip` is resolved by Fastify's `trustProxy` set to `config.trustProxy` (`false` when the list is empty). `addressKey` is what rate limits count by, so one host with a whole IPv6 /64 cannot multiply its counters.

### Health (`operations/http/health.ts`)

`GET /healthz` is public, has no rate limit and is not in the OpenAPI document. Its answers carry `Cache-Control: no-store`.

**Shared check.** At most one `database.check(2000)` is in flight. Concurrent requests share it, and a settled result is reused for 2 seconds; the next request after that starts a new check. Only the database result is shared; the address fields are per request. The handler takes a `now()` function (default `Date.now`) so the test controls the clock.

| Case | Status | Body (`application/json; charset=utf-8`) |
|---|---|---|
| Database answers | 200 | `{ "status": "ok", "version": "0.0.0", "database": "ok", "clientAddress": "203.0.113.7", "viaTrustedProxy": true }` |
| Database fails or does not answer within 2 s | 503 | `{ "status": "unavailable", "version": "0.0.0", "database": "unreachable", "clientAddress": "...", "viaTrustedProxy": false }` |
| Unexpected error | 500 | Problem Details `server-error` (catch-all) |

**Change from the current body.** Today's body is `{ status, version, database }`, with `database: "unavailable"` on failure. M1 adds `clientAddress` and `viaTrustedProxy`, and the failure value becomes `"unreachable"`. The two existing tests (`src/server/app.test.ts` and `src/server/healthz.integration.test.ts`) are rewritten for the new body and for `AppOptions`.

`clientAddress` is `normaliseAddress(request.ip)`. `viaTrustedProxy` is true when the peer, `normaliseAddress(request.socket.remoteAddress)`, passes `createTrustCheck(config.trustProxy)` and the request carries `X-Forwarded-For`, meaning the address came from a trusted proxy. Comparing normalised values avoids reporting an IPv4-mapped peer as a proxy. The address is never logged. A change of the database state is logged once: `warn` `database check failed` with the error (through the serializer), and `info` `database check recovered`.

### Catch-all errors and not-found outside `/api/v1` (`operations/http/errors.ts`)

The root error handler deals with every error that reaches it: everything outside `/api/v1`, every non-`ProblemError` re-thrown by the api scope, and the framework errors passed in by `frameworkErrors`. "Problem form" means `application/problem+json` and applies when the path starts with `/api/` or is `/healthz`. Every other path gets the HTML form.

| Error | Status | Problem form | HTML form |
|---|---|---|---|
| `ProblemError` (none reaches it in M1; kept so that later page routes can throw `problem.*`) | its status | its body | the generic page for its status |
| `isDatabaseUnavailable(err)` | 503 | `unavailable` | the generic page "Service unavailable" (redirect's own 503 page replaces it in M4) |
| Fastify client error (`code` starting `FST_`, `statusCode` 400–499) | its status when it has a slug (`problemSlugForStatus`), else 400 | the slug of that status; any 4xx without a slug becomes 400 `validation` without `errors` | the generic page for that status (400 for a 4xx without a slug) |
| anything else | 500 | `server-error` | the generic 500 page |

Each unexpected error (the rows that answer 5xx) is logged once at `error` with the request id, through the `err` serializer. No form carries an exception message, a stack, SQL, a path or a connection detail.

**Generic HTML page (`operations/http/error-page.ts`).** `renderErrorPage(status, requestId)` returns `text/html; charset=utf-8`, rendered from a fixed template string with `lang="en"`, a `<title>`, an `<h1>`, one sentence and `Request id: <code>{id}</code>`. It has a few inline style rules (allowed by `style-src 'unsafe-inline'`), no script and no external resource. The texts come from `t()`:
- 400: "Bad request", "Check the address.";
- 404: "Page not found", "Check the address.";
- 500: "Something went wrong", "Try again later.";
- 503: "Service unavailable", "Try again in a few minutes.".

Any other status uses the 400 texts for a 4xx and the 500 texts for a 5xx, with its own status code.

**Root not-found handler:** `registerOperationsHttp` receives `shellFallback(request, reply)` in its options, a callback that `admin-static.ts` exports and `app.ts` passes in (Fastify allows only one not-found handler per prefix, and the layering rules keep operations from importing `admin-static`). The handler:
- `GET` or `HEAD` under `/admin`: calls `shellFallback`, which returns the admin shell for a path that is not a file, as today;
- a missing admin file (`/admin/assets/…` or a known file extension): `shellFallback` returns 404 `text/plain` `Not Found`;
- a path starting with `/api/` returns Problem `not-found`;
- any other path returns the generic 404 page. Redirect replaces this in M4. `GET /` is a route (the redirect to `/admin`), not a not-found case.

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
export const denyAll: Authenticate;   // async () => null

export interface ApiFeature {
  name: string;                                   // OpenAPI tag, for example 'links'
  routes: FastifyPluginAsyncZod;                  // paths relative to /api/v1, for example '/links'
}
export interface RouteLimit {
  max: number;
  timeWindowMs: number;
  key?: 'caller' | 'address' | ((request: FastifyRequest) => string | undefined);   // default 'caller'
}
export interface ApiRouteConfig {
  auth?: 'required' | 'none';                     // default 'required'; M2 adds 'session'
  limit?: RouteLimit | readonly RouteLimit[];     // on top of the scope's limits
}
declare module 'fastify' {
  interface FastifyContextConfig { auth?: ApiRouteConfig['auth']; limit?: ApiRouteConfig['limit'] }
  interface FastifyRequest { auth: AuthContext | null }   // null only on auth: 'none' routes
}

export function registerApi(app: FastifyInstance, options: {
  authenticate: Authenticate;
  features: ApiFeature[];
  config: Config;
  version: string;
}): Promise<void>;
```

**The route option is `limit`, not `rateLimit`.** `@fastify/rate-limit` installs its own `onRoute` hook that acts on any route whose `config.rateLimit` is set, and its type declarations already define `FastifyContextConfig.rateLimit`. Our key is `limit`, so the plugin never sees a route option of ours, and our declaration adds only `auth` and `limit`, with no clash. `route-rules.ts` reads `config.limit` and builds the limiters itself with `app.createRateLimit(...)`. Route code never sets `config.rateLimit`; `route-rules` throws at registration if it is present. More generally, a route's `config` may hold only `auth` and `limit`; any other key (for example `config.cors`, which `@fastify/cors` would merge over its global options) makes `route-rules` throw at registration.

In M1, `cli.ts` passes `authenticate: denyAll`, so every authenticated route answers 401, and `features: []`. M2 passes accounts' `authenticate`. Tests pass `stubAuthenticate` from `src/server/test/auth.ts`:
- `Authorization: Bearer test-key` gives `{ user: { id: 'u1', username: 'test' }, via: 'key', keyId: 'k1' }`;
- `Authorization: Bearer test-key-2` gives `{ user: { id: 'u2', username: 'test2' }, via: 'key', keyId: 'k2' }`;
- the cookie `sf_session=test-session` gives `via: 'session', sessionId: 's1'` for user `u1`;
- anything else gives `null`.

**What `registerApi` installs.** Inside one scope `{ prefix: '/api/v1' }`, in this order:
1. `setValidatorCompiler(validatorCompiler)` and `setSerializerCompiler(serializerCompiler)` from `fastify-type-provider-zod`. The content-type parsers are reduced to `application/json` only (`removeAllContentTypeParsers()`, then JSON again), so `text/plain` and every other type get 415.
2. The CORS plugin (issue 6), only when `config.corsOrigins` is not empty. It answers preflights in its own `onRequest`, before `limitAddress`, so preflights are not rate limited; they are cheap and carry no credentials. `strictPreflight` is `false`: with `true`, an `OPTIONS` of a listed origin without `Access-Control-Request-Method` would get a plain-text 400; with `false` it gets the 204 preflight answer. An `OPTIONS` without a listed origin falls through to the 404/405 handler and gets a Problem.
3. `await scope.register(rateLimit, { global: false })` (`@fastify/rate-limit`), which provides the `createRateLimit` decorator the limiters below are built from (issue 6); then `decorateRequest('auth', null)`.
4. `onRequest`: sets `Cache-Control: no-store` on every answer of the scope (success, Problem and 404); then `limitAddress`, the cheap per-address limit on the whole scope (issue 6).
5. `onRequest`: the credential refusal (issue 7).
6. `onRequest`: `refuseBodyOnRead` (`no-body.ts`): a `GET` or `HEAD` request with `Content-Length` greater than 0 or any `Transfer-Encoding` header is refused with 400 `validation`, `errors: [{ field: 'body', message: 'A body is not accepted here' }]`. Fastify does not parse bodies on these methods, so without this hook the body would be ignored silently.
7. `@fastify/swagger` (issue 6), and an `onRoute` hook (`not-found.ts`) that records `{ method, url }` of every route of the scope except the CORS `OPTIONS *` route.
8. Every feature through `registerFeature(scope, feature, context)`: first the built-in feature `{ name: 'api', routes: openapiRoutes }` (`GET /openapi.json`), then `options.features` in order.
9. `setErrorHandler` (see below) is set before step 8, because a child scope copies the handler at its creation; features registered earlier would otherwise get the root handler. `setNotFoundHandler` (404 or 405, see below) is set after the features.

**`registerFeature` and the route rules.** Each feature gets its own child scope without an extra prefix, so its routes are written relative to `/api/v1` (`scope.get('/things', …)` serves `/api/v1/things`). In that child scope, `registerFeature` first adds the `onRoute` hook `routeRules(feature.name, context)`, then registers `feature.routes`. That is how the hook knows the feature of every route: it is created per feature. `registerApi` registers no route outside `registerFeature`, and features are the only way to add API routes. For every route of the feature, including the `HEAD` routes Fastify creates automatically for each `GET`, the hook does the following. Fastify copies a `GET` route's options into its automatic `HEAD` route before the `onRoute` hooks run, so the `HEAD` copy would otherwise get none of the hooks below; `onRoute` runs again for the `HEAD` route, and the rules apply there too (an integration test: with `denyAll`, `HEAD` on an authenticated `GET` route answers 401 and its handler is not called). `@fastify/swagger` hides `HEAD` routes from the document by default.
- `path` is `routeOptions.url` with the leading `/api/v1` removed; `PUBLIC_ROUTES` and the OpenAPI paths use it;
- it throws at registration if `schema.summary` is missing or `schema.response` has no 2xx entry;
- it throws if `config.auth === 'none'` and `METHOD path` is not in `PUBLIC_ROUTES`;
- it throws if `config.rateLimit` is set or `config` holds any key other than `auth` and `limit`, or if `path` has a regular-expression parameter (`:id(…)`) or two parameters in one segment, so the 404/405 matcher stays exact;
- it throws if `schema.body` or `schema.querystring` is not a strict Zod object (`z.strictObject`), or if the query schema declares a name the credential refusal refuses (see issue 7);
- after all features have registered, `verifyRoutes` checks every route, public ones too: the `preValidation` of a public route starts with its recorded limiters, that of any other route with `identify`, its limiters and `requireAuth`, and neither has `onRequest` or `preParsing`;
- it sets `schema.querystring` to `z.strictObject({})` when absent;
- it sets `bodyLimit: 65536`;
- it adds `'4xx'` and `'5xx'` responses of `problemSchema` under the content type `application/problem+json` when not named (the document lists errors under that type only), sets `schema.tags` to `[feature.name]`, and sets `schema.security = []` for public routes;
- it prepends route-level `preValidation` hooks, in this order: for `auth: 'required'`: `identify` (calls `authenticate`, sets `request.auth`, or remembers the 401), then `limitCaller`, then the route's own limiters if any, then `requireAuth` (throws the remembered 401); for `auth: 'none'`: `limitPublic`, then the route's own limiters if any. Last, for a `POST`, `PUT`, `PATCH` or `DELETE` route without `schema.body`: `refuseBody`, which throws 400 `validation` with `errors: [{ field: 'body', message: 'A body is not accepted here' }]` unless `request.body === undefined`. "No body allowed" is this check, not a `schema.body`, so the OpenAPI document shows no request body for these routes.

```ts
export const PUBLIC_ROUTES = [
  'POST /session', 'GET /setup', 'POST /setup', 'GET /site',
  'GET /openapi.json', 'GET /public/stats/:keyword',
] as const;   // paths relative to /api/v1; no setting or option extends this list
```

**Request order.** The order inside `/api/v1` is:
1. request id (assigned at arrival; the header is written in `onSend`);
2. CORS (`onRequest`, only with `CORS_ORIGINS`);
3. per-address limit `limitAddress` (`onRequest`);
4. credential refusal (`onRequest`);
5. body refusal on `GET` and `HEAD` (`onRequest`);
6. body parsing: 415, 413, malformed JSON;
7. authentication (`preValidation`);
8. rate limits of [ADR 0011](../adr/0011-built-in-rate-limiting.md) (`preValidation`);
9. 401 if authentication failed;
10. body refusal on body-less routes (`preValidation`);
11. Zod validation;
12. handler;
13. response serialisation.

404 and 405 come from the not-found handler, which runs the scope's `onRequest` hooks (steps 2 to 5) but none of the route-level hooks, so they come before authentication. Failed authentication is counted against the caller's address before the 401 is sent.

**Extension points for M2.** `ApiRouteConfig.auth` gains `'session'` (a session is required; a key gets 403). The `Origin` check for cookie-authenticated `POST`, `PATCH` and `DELETE` ([ADR 0005](../adr/0005-accounts-and-sessions.md)) is a route-level `preValidation` hook that `route-rules` inserts right after `identify`, comparing `Origin` with `config.publicUrl`. M1 leaves both out.

**Problem Details (`shared/problem.ts`).** The error class and helpers live in `src/shared` so that both `operations` (catch-all) and `api` use them without importing each other. Route code imports `problem` from `src/shared/problem.ts`.

```ts
export const PROBLEM_SLUGS = {
  'validation': 400,
  'unauthenticated': 401,
  'forbidden': 403,
  'not-found': 404,
  'method-not-allowed': 405,
  'conflict': 409,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'rate-limited': 429,
  'server-error': 500,
  'unavailable': 503,
} as const;
export type ProblemSlug = keyof typeof PROBLEM_SLUGS;
export function problemSlugForStatus(status: number): ProblemSlug | undefined;   // the slug of that status, if any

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
  payloadTooLarge(): ProblemError,                                                          // 413
  unsupportedMediaType(): ProblemError,                                                     // 415
  rateLimited(retryAfterSeconds: number): ProblemError,                                     // 429, Retry-After, retryAfter
  unavailable(detail?: string): ProblemError,                                               // 503
};
```

These eleven slugs are the complete list in M1; a new slug is added to `PROBLEM_SLUGS`, the catalogue and this table together. Helpers return the error and route code writes `throw problem.notFound()`. `server-error` has no helper: only the catch-all produces it. Titles and default details come from `t('problem.<slug>.title')` and `t('problem.<slug>.detail')`. The body is `{ type, title, status, detail, requestId, errors?, retryAfter? }` with `Content-Type: application/problem+json`. The error handlers set each entry of `ProblemError.headers` once with `reply.header`; that is the only place `WWW-Authenticate`, `Allow` and `Retry-After` are set.

**API error handler.** It handles `ProblemError` and the framework's own errors, and re-throws everything else to the catch-all:

| Error | Answer |
|---|---|
| `ProblemError` | its Problem |
| `hasZodFastifySchemaValidationErrors(err)` | 400 `validation`; `errors[].field` is `<part>.<path>` (`body.url`, `query.pageSize`, `params.id`), `message` is Zod's message without the input value |
| `FST_ERR_CTP_INVALID_MEDIA_TYPE` | 415 `unsupported-media-type` |
| `FST_ERR_CTP_BODY_TOO_LARGE` | 413 `payload-too-large` |
| `FST_ERR_CTP_INVALID_JSON_BODY`, `FST_ERR_CTP_EMPTY_JSON_BODY` | 400 `validation`, `errors: [{ field: 'body', message: 'The body is not valid JSON' }]` |
| `isResponseSerializationError(err)` and anything else | re-thrown, so the catch-all answers (500 `server-error`, 503 `unavailable` for a database failure, or the 4xx rule for other Fastify client errors) and logs the 5xx |

Response schemas are plain `z.object` (strip mode), so a field not named in the schema is dropped from the answer. Input schemas are `z.strictObject`, so an unknown body field or query parameter (for example `format=xml`) is a 400.

**404 and 405 inside `/api/v1` (`api/not-found.ts`).** The not-found handler matches the request path, without its query, against the recorded patterns. Each pattern is turned into a regular expression by escaping every regular-expression character of its literal parts (`. * + ? ^ $ { } ( ) | [ ] \`), then replacing each `:name` segment with `[^/]+` and a trailing `*` with `.*`, anchored at both ends. If any pattern matches, the answer is 405 `method-not-allowed` with `Allow` (the sorted methods of the matching patterns). Otherwise it is 404 `not-found`. For example, `/api/v1/things/:id` matches `/api/v1/things/42` but not `/api/v1/things/42/x`, and a catch-all route `/api/v1/files/*` matches `/api/v1/files/a/b`.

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
| `strictPreflight` | `false` (with `true`, a listed origin's `OPTIONS` without `Access-Control-Request-Method` would get a plain-text 400; with `false` it gets the 204 preflight answer) |
| `hideOptionsRoute` | `true` |

An unlisted origin gets no `Access-Control-*` header. When `CORS_ORIGINS` is set, `Vary: Origin` is on every answer of the scope; when it is unset, the plugin is not registered and no answer carries `Vary: Origin`. CORS runs before `limitAddress`, so a cross-origin client can read a 429.

**Rate limits (`api/rate-limit.ts`).** `@fastify/rate-limit` is registered in the api scope with `global: false` and the default in-memory store. No route ever carries `config.rateLimit` (see `limit` above), so the plugin's own route hook does nothing; every limiter is created by our code with `app.createRateLimit(options)` and installed as a hook that throws `problem.rateLimited` itself. The plugin's own request handler (`app.rateLimit`) is not used, because it shares one per-request "already ran" flag across all limiters made with it, so a second limiter on the same request would be skipped. A limiter created once and reused on several routes shares one counter.

| Limiter | Hook | Created | Key | Limit |
|---|---|---|---|---|
| `limitAddress` | scope `onRequest` | once | `addr:<addressKey(request.ip)>` | `ADDRESS_LIMIT` = 1200 per 60 000 ms, before body parsing and authentication |
| `limitCaller` | route `preValidation` | once | `key:<keyId>` or `session:<sessionId>`; `address:<addressKey(request.ip)>` when `identify` found no caller | `API_LIMIT` = 600 per 60 000 ms |
| `limitPublic` | route `preValidation` | once | `public:<addressKey(request.ip)>` | `PUBLIC_LIMIT` = 120 per 60 000 ms, shared by every `auth: 'none'` route |
| route `limit` | route `preValidation` | once per entry per route | see below | the entry's `max` and `timeWindowMs`, in addition to the limiters above |

The limits of [ADR 0011](../adr/0011-built-in-rate-limiting.md) stay in `preValidation`, after `identify`. `limitAddress` is an additional coarse guard against floods that would otherwise cost body parsing and an `authenticate` call each.

**Keys of route limits.** A route limit's key is always `route:<METHOD> <path>#<index>:` followed by the value:
- `caller` (default): `user:<user.id>` when `request.auth` is set, else `address:<addressKey(request.ip)>`;
- `address`: `address:<addressKey(request.ip)>`;
- a function: methods that share one route options object share one counter (the key names the methods and path of the route). It runs before validation, so it must treat `request.body` and `request.query` as `unknown`. Its result is normalised to Unicode NFC and lowercase here, so a function must return the same canonical form that the lookup uses; a result longer than 64 characters is replaced by its SHA-256 in hex; `undefined`, an empty string or a thrown error falls back to the `caller` key. The value is prefixed `fn:`.

**Common limiter options.** Every limiter uses:
- `cache: 10000`, the explicit size of its in-memory LRU store (per limiter);
- no `errorResponseBuilder` and no header options: the limiter calls the counter and throws `problem.rateLimited(Math.ceil(ttl / 1000))` itself, so the plugin writes no header at all.

The answer is 429 `rate-limited` with `retryAfter`, and the one `Retry-After` header is set by the API error handler from `ProblemError.headers`. `request.ip` follows `TRUST_PROXY`. The numbers are constants in `rate-limit.ts` ([ADR 0011](../adr/0011-built-in-rate-limiting.md)), not configuration.

### Credentials in the URL, pagination and usage log (issue 7)

**Credential refusal (`api/credentials-in-url.ts`).** An `onRequest` hook in the api scope checks the query as Fastify parsed it (`request.query`, populated before `onRequest` in Fastify 5), so the hook and the routes read the same query, including what follows a `#` (fast-querystring does not stop there). It refuses the request if any parameter name, lowercased, is one of `REFUSED_QUERY_NAMES` = `api_key`, `apikey`, `api-key`, `key`, `token`, `access_token`, `access-token`, `signature`, `username` or `password`, if any parameter name contains a key (`/sf_[A-Za-z0-9_-]{43}/`, anywhere in the name), or if any value (each of an array) as a whole matches the key format `/^sf_[A-Za-z0-9_-]{43}$/`. The answer is 400 `validation` with the detail "API keys and credentials are accepted only in the Authorization header" and `errors: [{ field: 'query.<name>', message: 'Not accepted in the URL' }]`; when the parameter name contains a key, the field is `query` without the name. No value is echoed. As a second guard, the API error handler names an unknown query field that contains `sf_` only as `query`, with the generic message. The hook relies on the default query parser, which gives only strings and arrays of strings. The hook runs before authentication, so `authenticate` is never called. A value that merely starts with `sf_` passes.

This reserves those ten names for every API route: no later route can use `key` or `username` as a query parameter (filters use names such as `keyword` or `user`). `route-rules` enforces it at registration.

**Pagination (`shared/pagination.ts`).** Query numbers are digits only, so `1.5`, `1e2`, `+1`, ` 1`, `0x10` and an empty value are refused before conversion.

```ts
const digits = z.string().regex(/^[0-9]{1,9}$/).transform(Number);
export const pagedQuerySchema = z.strictObject({
  page: digits.pipe(z.number().int().min(1)).default(1),
  pageSize: digits.pipe(z.number().int().min(1).max(100)).default(25),
});
export function pagedResponseSchema<T extends z.ZodType, E extends z.ZodRawShape = {}>(item: T, extra?: E):
  z.ZodObject<{ items: z.ZodArray<T>; page: z.ZodNumber; pageSize: z.ZodNumber; totalItems: z.ZodNumber; totalPages: z.ZodNumber } & E>;
export function listResponseSchema<T extends z.ZodType>(item: T): z.ZodObject<{ items: z.ZodArray<T> }>;
export function pageInfo(page: number, pageSize: number, totalItems: number):
  { page: number; pageSize: number; totalItems: number; totalPages: number };   // totalPages = ceil(totalItems / pageSize), 0 when none
```

- **Extending the query.** Routes add their own fields with `pagedQuerySchema.extend({ ... })`, which stays strict.
- **No random order.** The shared schemas offer no ordering at all. Each route's `sort` is a closed enum without `random`.
- **Beyond the last page.** A page past the end answers 200 with empty `items`; routes compute `offset = (page - 1) * pageSize` and skip the list query when the offset is past the total count.
- **OpenAPI.** The query schemas parse digit strings, so the generated document would show a string with a pattern. An override on each field makes it `type: 'integer'`, `minimum: 1`, `default: 1` for `page` and `type: 'integer'`, `minimum: 1`, `maximum: 100`, `default: 25` for `pageSize`, with the descriptions kept. Zod leaves `default` out of query schemas, so the field metadata carries it as `x-default` and the OpenAPI `transform` renames it to `default`.

**Usage log.** The API usage log is the request log line defined above (issue 4 builds the hook with its fields; issue 7 adds the level mapping and the API log-capture tests). It never holds the query string, so a refused key is never logged.

### CI compose check (G7)

One step in the `build` job. The workflow sets `POSTGRES_*` at job level, and Compose reads the shell environment before `.env`, so each case runs in a clean environment and a fresh directory:
1. For each case, create `$RUNNER_TEMP/compose-<case>/` holding a copy of `compose.yaml` and that case's `.env`: `complete` (all variables set), `no-public-url` (no `PUBLIC_URL` line), `empty-password` (`POSTGRES_PASSWORD=`).
2. In that directory run `env -u PUBLIC_URL -u DATABASE_URL -u POSTGRES_USER -u POSTGRES_PASSWORD -u POSTGRES_DB -u SHORTFORGE_VERSION docker compose config --quiet`.
3. `complete` must exit 0. The other two must exit non-zero, and stderr must contain `PUBLIC_URL must be set` and `POSTGRES_PASSWORD must be set` respectively.

### Screens

None. No route, component or mockup is added. The admin start page at `/admin` is unchanged, apart from receiving the security headers.

### Operator documentation touched in M1

- **README, "Running behind a proxy"** (new section): only Caddy listens publicly; `TRUST_PROXY` lists the proxies whose `X-Forwarded-For` is believed; the Caddy override pins its network to `10.213.0.0/29`, gives Caddy the fixed address `10.213.0.2` and sets `TRUST_PROXY` to that address; a proxy on the host reaches the container from Docker's bridge: set `TRUST_PROXY` to the gateway address `/healthz` shows as `clientAddress` (amendment, ADR 0032: the default is `none`, no longer the private ranges); set `TRUST_PROXY=none` when nothing proxies; check the result with `GET /healthz` (`clientAddress`, `viaTrustedProxy`); a wrong setting makes every visitor share one rate-limit counter.
- **README and CONTRIBUTING:** the `.env` lines (G4), the compose names (G2), `GET /healthz` described as reporting the version, the database state and the resolved client address.
- **`docs/architecture/infrastructure.md`:** the compose names (G2).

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
- **Catch-all.** The root handler of operations answers everything that reaches it. It logs unexpected errors once, maps database unavailability to 503, maps any other 4xx without a slug to 400, and chooses the Problem or HTML form by path.
- **Result.** An API caller always gets Problem Details with a `requestId`, never HTML. A request never gets two error forms, and only a `ProblemError` carries a specific message.

**Startup failures.** Each failure exits with code 1 and one message:

| Failure | Where it is written |
|---|---|
| invalid configuration | stderr, plain text, every faulty variable, no value |
| wrong Node major | stderr |
| database unreachable after 10 attempts | `fatal` line, names `DATABASE_URL`, not its value |
| unknown applied migration, changed migration, failing migration | `fatal` line naming the file or `created_at`; nothing applied |
| migration lock not obtained within 5 minutes | `fatal` line with the lock message; nothing applied |
| unknown or invalid setting, unreadable `settings` | `fatal` line naming the key, or "cannot be read" |
| port 3000 in use | `fatal` line |

A signal during startup is not a failure: it exits with 143 or 130 (see "Signals and shutdown").

**Edge cases.**
- **Concurrent starts.** Two containers starting at once serialise on `pg_advisory_xact_lock(1, 1)`. The second finds nothing pending. If the first holds the lock for more than 5 minutes, the second stops with the lock message.
- **Database outage while running.** `/healthz` answers 503 within 2 s (at most 2 s later than the outage began, because of the shared result). API routes that touch the database answer 503 `unavailable`, and pages answer the generic 503 page. The process keeps running, and the pool reconnects by itself.
- **Health probes in bulk.** Many concurrent `/healthz` requests cost one database check per 2 seconds.
- **`LOG_LEVEL=debug` or `trace`.** No log output reaches a response: logs go only to stdout, and no handler includes log or error text. The serializers apply at every level.
- **Database error text.** A failing query never puts its SQL, its parameters, `detail` (which can contain a row's values) or its message in a log line or a response.
- **Unmatched paths.** For unmatched paths, `route` in the request log is `null`. The raw URL is never logged.
- **Bad URLs.** A path with invalid percent-encoding (`/%zz`) answers 400 through the catch-all: the generic 400 page, or Problem `validation` under `/api/`.
- **`/api/v1` paths.** `/api/v1` with nothing after it, and unknown paths under it, give 404 `not-found`. A known path with an unknown method gives 405 with `Allow`. `OPTIONS` without CORS configured is a 405 unless the path is unknown.
- **Bodies.** A body on a `POST`, `PUT`, `PATCH` or `DELETE` route without a body schema gives 400 `validation` (`body`). An empty body with `Content-Type: application/json` gives 400 `validation` (`body`, not valid JSON), also on those routes. A `GET` or `HEAD` with a body (`Content-Length` above 0 or `Transfer-Encoding`) is refused with 400 `validation` (`body`) before parsing, on every path of the scope, including unknown ones.
- **Duplicated query parameters.** Repeated parameters, such as `page=1&page=2`, arrive as an array and fail validation with 400.
- **Credential refusal.** It compares names case-insensitively and values exactly. A keyword such as `sf_promo` passes, and a full key-shaped value in any parameter is refused.
- **Response schema mismatch.** A handler that returns a body failing its response schema gives 500 `server-error`. The mismatch is logged, not sent.
- **Rate limits.** A caller over 600 per minute on one key does not affect another key. An unauthenticated caller with a wrong key is counted by address, so a misconfigured `TRUST_PROXY` makes all such callers share one counter; `/healthz` shows the resolved address so the operator can check. All addresses of one IPv6 /64 share counters. Each limiter remembers at most 10,000 keys; when full, the least recently used key is forgotten, which can give that caller a fresh window.
- **Shutdown.** A request in flight during `SIGTERM` completes if it finishes within 8 s. New connections are refused, and keep-alive requests get 503 from Fastify while closing (one of the two answers without `onSend` headers).
- **Image without `drizzle/`.** A missing journal is a startup failure: `Migration files are missing from the image.`

## Testing approach

The levels follow [ADR 0003](../adr/0003-stack.md) and [ADR 0024](../adr/0024-ci-checks.md):
- **Unit tests** are Vitest without a database (`*.test.ts`).
- **Integration tests** are Vitest with Fastify `inject` and a real PostgreSQL (`*.integration.test.ts`). They are skipped locally without `DATABASE_URL` and fail in CI without it, as the current health test does.
- **Contract tests** check each API answer against its route's response schema and content type.
- **End-to-end tests** are Playwright on the built image under Compose.

**Shared test helpers** (`src/server/test/`, never built and never in the image, see G11 and "Import rules"; they import modules only through `index.ts`):
- `createTestDatabase()` creates a database named `sf_test_<random>` through `DATABASE_URL` and drops it afterwards, so migration tests start from nothing and test files can run in parallel.
- `testConfig(overrides)` builds a valid `Config` through `parseConfig`.
- `captureLogger()` returns `{ logger, lines }`: a logger from `createLogger('trace', stream)` writing to an in-memory array of parsed lines, also installed with `setLogger` for the test file, so the real serializers are under test.
- `buildTestApp({ features, authenticate, config, database })` calls `buildApp` with `stubAuthenticate`, `testConfig()` and a captured logger by default.
- `stubAuthenticate` (described under API framework).

**Shared fixture routes** (`src/server/test/fixture-routes.ts`). `fixtureFeature(db?)` is an `ApiFeature` named `fixtures`, its paths relative to `/api/v1`:
- `GET /things`, a paged list; `POST /things` with a strict body; `GET /things/:id` that throws `problem.notFound()`; `DELETE /things/:id` without a body schema;
- `GET /limited` with `limit: { max: 3, timeWindowMs: 60000 }`;
- `GET /boom` that throws a plain `Error` with the message `boom-message-probe`; `GET /leak` that returns a field missing from its schema; `GET /bad-shape` that fails its response schema;
- `GET /db` that queries the database; `GET /db-leak` that runs the same parameterised insert into `settings` twice, `db.execute(sql\`INSERT INTO settings (key, value) VALUES (${probe}, '"x"')\`)` with `probe = 'leak-probe-<random>'`, so the second raises a unique violation whose `detail` contains the probe.

`fixturePublicFeature` is an `ApiFeature` named `public-fixtures` with two `auth: 'none'` routes on paths from `PUBLIC_ROUTES`, `GET /site` and `GET /public/stats/:keyword`, used by the public-limit tests. `serve-fixture.ts` runs `serve({ port: 0, createApp })` for the start-and-stop tests and prints the port.

| Issue | Unit | Integration (PostgreSQL) | Contract and end to end |
|---|---|---|---|
| 1 Skeleton gap | ESLint fixture test: each rule under "Import rules" fires (deep import, `operations` importing `api`, production file importing `test/`, `request.hostname`, `reply.hijack()`) and a test file importing `test/` passes | — | CI: the compose check (G7) with its three cases in a clean environment; the image runs `shortforge serve` by default (the e2e job proves it); the image has no `dist/server/test` (G11); `drizzle-kit generate` followed by `git diff --exit-code drizzle` in the lint job (no schema change without its migration) |
| 2 Configuration and startup | Every variable: default, valid, invalid; unset equals empty; `PUBLIC_URL` with path, query, fragment or credentials refused; trailing slash removed; invalid `HOME_URL`; `*` in `CORS_ORIGINS` and `TRUST_PROXY`; `true` in `TRUST_PROXY`; `ALLOW_DUPLICATE_URLS` default `false`; several errors in one message; a `DATABASE_URL` password never in the message; schema key set equals the eleven names; frozen result; `http` warning; Node major check; `runStartup` order with fakes; an aborted signal stops `runStartup` before the next step; `getConfig`, `getLogger` and `getDb` throw before their setters; `t()` (placeholders, unknown key throws); `formatDateTime` in a non-UTC zone | Start-and-stop, each a child process running `serve-fixture.ts` against a test database: after `listen`, `SIGTERM` refuses new connections, lets a request in flight complete and exits 0 within 8 s; `SIGTERM` while `connectWithRetry` waits on an unreachable database exits 143 within 1 s with no further attempt logged; `SIGTERM` during a fixture migration folder whose second file runs `SELECT pg_sleep(2)` exits 143, leaving no table of the first file and no history row | — |
| 3 Database, migrations, settings | `connectWithRetry` with a fake sleep (10 attempts, message, abort); `isDatabaseUnavailable` cases, including `ECONNREFUSED` and SQLSTATE `57P01` wrapped one and two levels deep in `cause` (as drizzle wraps them) and a cyclic `cause`; settings key checks (blank, unknown) and value validation | Fresh database migrates; second run applies nothing; two pools run `runMigrations` at once and each migration is applied once; a pool holding `pg_advisory_lock(1, 1)` makes a run with `lock_timeout` lowered for the test stop with the lock message; a fixture folder whose second file fails leaves no table and no history row and names the file; a database with an extra applied row stops with the "newer image" message, unwrapped; a changed file stops, unwrapped; `created_at` read as a string matches its journal entry; each file logged with `durationMs`; `getSetting` default, `setSetting` add and update (same value twice), `deleteSetting`; 20 concurrent `setSetting` calls leave one row; `validateAllSettings` with an unknown key, an invalid value and a dropped table | — |
| 4 Logging, errors, headers, health | `audit` allow list, 200-character cut, importer fields kept, `username` dropped and no actor fields for `session.login_failed` with a `null` actor, non-primitive values dropped; request-log field set; `err` serializer: a pg-shaped error keeps class, code and constraint and loses message, `detail`, `where` and the first stack line, a drizzle-shaped error with `query` and `params` loses both and its message, a plain `Error` keeps its message, `cause` serialised by the same rules; `req` and `res` serializers; security headers by path, with the three added CSP directives and HSTS only for an `https` `PUBLIC_URL`; error page template escapes the id and uses `t()`; `normaliseAddress`, `addressKey` (IPv4-mapped, two addresses of one /64 give one key), `createTrustCheck` | `/healthz` 200 with version, `Cache-Control: no-store`, address and `viaTrustedProxy` (with `remoteAddress` and `X-Forwarded-For` inside and outside `TRUST_PROXY`, and an IPv4-mapped peer without `X-Forwarded-For` giving `false`); 503 against an unreachable database within 2 s; ten concurrent `/healthz` calls run one check, and a call after the 2-second window (controlled clock) runs a new one; `X-Request-Id` on success, 404, error and static file; incoming `X-Request-Id` ignored; error body id equals the header; plain `Error` outside the API gives the HTML 500 with only title and id; `/%zz` gives the HTML 400 page with a request id, `/api/v1/%zz` Problem `validation`; database unreachable gives 503 in both forms; captured logs contain no address, user agent, cookie, authorization or query string; with `renderErrorPage` mocked to throw (`vi.mock`), `GET /nope?probe=q1` from `remoteAddress` `198.51.100.9` leaves neither `198.51.100.9` nor `probe` in any captured line; `LOG_LEVEL=debug` leaves responses unchanged; CSP on `/admin`, `/admin/color-scheme.js` and a 404; `GET /` redirects to `/admin` | Playwright on the image: `/healthz` answers 200 with the image version; `/admin` loads with the CSP and `frame-ancestors 'none'` and no CSP violation in the console; an unknown page shows the generic 404 page with a request id |
| 5 API framework | `problem.*`: status, slug, URN type, members and headers for every helper; `PROBLEM_SLUGS` and `problemSlugForStatus`; `route-rules` throws for a route without summary, without a 2xx response, with a non-strict input schema, with a refused query name, with `config.rateLimit`, with a regular-expression parameter, or with `auth: 'none'` outside `PUBLIC_ROUTES`; `PUBLIC_ROUTES` matched without the `/api/v1` prefix; feature tag set from `registerFeature`; 404 and 405 pattern matching, including a literal `.` in a path and a trailing `*` | With `stubAuthenticate`: 401 `unauthenticated` with `WWW-Authenticate: Bearer` and `requestId`; `request.auth` set for key and cookie; with `denyAll`, every route 401; 404 and 405 (with `Allow`) without calling the authenticator; 415 for `text/plain`; 413 `payload-too-large` over 64 KB; malformed JSON 400; unknown body field and `format=xml` 400 with `errors`; `DELETE /things/1` with a JSON body gives 400 `validation` field `body`, and without a body passes validation; `GET /things` with a body (`Content-Length` and, separately, `Transfer-Encoding: chunked`) gives 400 `validation` field `body` before the authenticator is called; `/leak` drops the extra field; `/boom` and `/bad-shape` give 500 `server-error` with id, no message, logged once with the id, and the `/boom` log line keeps `boom-message-probe`; `/db-leak` gives 500 and no captured line contains `leak-probe`, while the line has `code` `23505` and the constraint name; `/db` against an unreachable database gives 503 `unavailable`; each error type's status class (2xx, 4xx, 5xx); each header sent once; a route `limit` never reaches the plugin's own route hook (no `x-ratelimit-*` header, its 429 has one `Retry-After`) | Contract: one success (`application/json; charset=utf-8`) and one error (`application/problem+json`) of the fixture routes validated against their schemas |
| 6 OpenAPI, CORS, rate limits | Route-limit key building: prefix, NFC and lowercase, 64-character hash, fallback on `undefined` and on a throwing function | `openapi.json` 200 without credentials, valid OpenAPI 3.1 (parser), with version, servers, both schemes, the `Problem` component, tags, `security: []` on public routes, and no request body on `DELETE /things/{id}`; CORS unset gives no CORS header and no `Vary: Origin`; listed origin preflight 204 with `Max-Age: 600`, methods, headers, exposed headers, `Vary: Origin` and no `Allow-Credentials`; unlisted origin gives no CORS header; 601st call by one key gives 429 with one `Retry-After`, `retryAfter` and no `x-ratelimit-*` header, while a second key still passes; failed authentication counted per address (`remoteAddress` and `TRUST_PROXY`); two `remoteAddress` values in one IPv6 /64 share the public counter; public routes share 120 per address across the two public fixture routes; `GET /limited` refuses the 4th call while `limitCaller` still has room; the 1201st request in a minute from one address gets 429 from `limitAddress`, also on an unknown path, without the authenticator being called | Playwright: `/api/v1/openapi.json` answers 200 from the image |
| 7 Credentials in URL, pagination, usage log | `pagedQuerySchema`: defaults 1 and 25; `page=0`, `pageSize=0`, `pageSize=101`, `1.5`, `1e2`, `+1`, `abc` and an empty value refused; `pageInfo` with zero items gives `totalPages` 0 | Each refused name and a full key value in any parameter give 400 before the stub is called; `keyword=sf_promo` passes; the key never appears in the response or captured logs; fixture paged list beyond the last page gives 200 and empty `items`; log levels `info`, `warn` for 401, 403 and 429, `error` for 500 with class and stack; a request with a query string logs no query | Contract: the fixture list matches `pagedResponseSchema` |

**Browser flows** (`e2e/foundation.spec.ts`, next to the existing `admin.spec.ts`):
1. Health of the image: the version, `database: ok` and a client address.
2. The admin start page under the CSP, without a console CSP violation.
3. `GET /api/v1/openapi.json`, plus an unknown API path that answers Problem Details whose `requestId` equals `X-Request-Id`.
4. An unknown page path that shows the generic 404 page.

The stack is the CI `e2e` job's Compose stack, so these flows also prove that migrations and settings validation succeed at startup.

### Build order

| Order | Issue | Depends on | Notes |
|---|---|---|---|
| 1 | Repository skeleton, tooling, Dockerfile, compose and CI (gap G1–G9, G11) | — | Small. `cli.ts` with `serve` delegating to the current start-up, the compose and Caddy changes, `.env.example` and the README, CONTRIBUTING and infrastructure lines, the import rules, the test-code exclusion, the CI compose check |
| 2 | Configuration schema and startup sequence | 1 | `config.ts`, `strings.ts`, `format.ts`, `startup.ts` with the step array, signal handling and shutdown, logger creation |
| 3 | Database connection, migration runner and settings table | 2 | Adds the Drizzle dependencies, `drizzle/`, G10 and the CI schema check |
| 4 | Logging, request ids, audit events, error pages, security headers and health endpoint | 2, 3 | Needs `isDatabaseUnavailable` and `check(timeout)` from 3; brings the serializers, `address.ts`, `shared/problem.ts` and `AppOptions` |
| 5 | API framework: validation, Problem Details, authentication hook, route options | 2, 3, 4 | Re-throws to the catch-all of 4; uses the request log of 4 and `shared/problem.ts` |
| 6 | OpenAPI document, CORS and API rate limits | 5 | Can run in parallel with 7 |
| 7 | Credentials-in-URL refusal, pagination schemas and API usage log | 5 (and 4) | Can run in parallel with 6 |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The only parallel window is 6 with 7. Both touch `register.ts`; 6 owns the swagger, CORS and limiter lines and 7 owns the `onRequest` refusal line, so their conflicts are one-line merges.

## Decisions

1. **Entry and startup.**
   - The image runs `shortforge serve` through a shell wrapper with `exec`, so Node is PID 1 and receives `SIGTERM` directly.
   - The startup order is one array in `startup.ts`. M2 and M4 insert their steps at positions 4 and 6, and no hook system or event bus is added.
   - The port stays fixed at 3000, and `serve({ port })` is an internal parameter used only by the start-and-stop tests.
   - `serve` receives the app factory from `cli.ts`, so `operations` never imports `app.ts` or `api`.
   - Signal handlers are installed before step 1; a signal during startup stops retries, rolls back an open migration transaction, ends the pool and exits 143 (or 130). The shutdown timer is 8 seconds, inside Docker's default 10-second stop timeout.
2. **Configuration.**
   - Booleans and integers are parsed from strings with digit and word checks, not `z.coerce`, so `KEYWORD_LENGTH=6.5` or `PUBLIC_STATS=1` are errors.
   - Every rule message is a catalogue string, so no Zod message can echo a value.
   - `TRUST_PROXY` becomes Fastify's `trustProxy` array directly; Fastify's `proxy-addr` already understands CIDR, so no library is added.
3. **Migrations.**
   - The runner uses the two-key advisory lock `(1, 1)`. Two-key and one-key locks do not overlap in PostgreSQL, and namespace 1 is reserved for operations, so link creation's URL-hash locks cannot collide with it.
   - The runner keeps drizzle's history table format ([ADR 0025](../adr/0025-migration-runner.md)).
   - The transaction has a 5-minute `lock_timeout`, so a stuck lock ends in a clear message rather than a hang.
4. **Settings functions take `db` explicitly.** This keeps them testable against per-test databases. Only operations calls them; other modules call `getSiteName()` and similar functions in M2.
5. **Logging.**
   - Fastify's default request logging is turned off, and one `onResponse` hook writes the only request line. This replaces Fastify's default fields, which include the client address and URL.
   - `requestIdHeader: false` ignores client-supplied ids.
   - The `err`, `req` and `res` serializers sit on the pino instance, so even Fastify's own fallback lines carry no URL, address, database message, `detail` or query parameter.
6. **Error handling.**
   - The `/api/v1` handler answers only `ProblemError` and Fastify client errors and re-throws everything else to the root catch-all, which alone logs unexpected errors and decides 500 or 503 and the Problem or HTML form.
   - The two forms are chosen by path prefix (`/api/` and `/healthz`), not by the `Accept` header.
   - `ProblemError` and the helpers live in `src/shared/problem.ts`, which both modules import; that removes the `operations`–`api` cycle.
7. **Headers in `onSend`.** Request id and security headers are set in root `onSend` hooks, not `onRequest`, so they are present on error answers, 404 answers and static files alike. The two answers that skip `onSend` are listed, and raw replies are forbidden by lint.
8. **Authentication.**
   - `registerApi` receives `authenticate` as a parameter. In production M1 it is `denyAll`, and tests use `stubAuthenticate` from `src/server/test/`.
   - `AuthContext.user.id` is an opaque string to the framework; accounts chooses the representation behind it.
   - Authentication returns `null` for "no valid credential". It may throw its own 401 `ProblemError`, which keeps accounts' own titles.
9. **Input strictness.** Strict input is enforced at registration: routes whose body or query schema is not `z.strictObject` fail to register, and routes without a query schema get an empty strict one. Body-carrying routes without a body schema refuse any body in `preValidation`, and `GET` and `HEAD` refuse a body in `onRequest`. "Unknown fields are refused" therefore holds by construction, not by review.
10. **Limiter order and sharing.**
    - The limiters of [ADR 0011](../adr/0011-built-in-rate-limiting.md) run as route-level `preValidation` hooks after `identify`, so they can key by key or session, and failed authentication is counted per address before the 401.
    - One shared `limitPublic` instance gives the 120-per-minute counter shared across all public routes.
    - Route limits are separate limiters added on top, never replacing the 600. The route option is `limit`, never the plugin's `rateLimit`.
    - A coarse `limitAddress` of 1200 per minute guards the whole scope in `onRequest`, before body parsing and authentication.
    - Addresses are counted normalised, IPv6 by /64.
11. **404 for pages in M1.** Unknown page paths get the generic HTML 404 page, and missing admin files get a plain-text 404, until redirect's own 404 page arrives.
12. **`admin-static.ts`.** Static serving and the `GET /` redirect stay as they are, only moved out of `app.ts`. Links takes it over with the admin shell, so M1 does not design it further.
13. **One request log line for everything.** API and non-API requests share the same hook and level mapping. The API usage log is that line, so no second log exists.
14. **Settled open questions.** All eight questions below were decided on their recommendation (a):
    - Compose names are `shortforge` and `pgdata`.
    - The migration runner is our own, over drizzle's files and history table. [ADR 0025](../adr/0025-migration-runner.md) records this and is still `proposed`; this design follows it as proposed, and the ADR stays `proposed` until the project's phase approval accepts it.
    - CORS uses `@fastify/cors`.
    - `@readme/openapi-parser` validates the document as OpenAPI 3.1 in tests.
    - Successful health probes are logged at `debug`.
    - Invalid boolean values are refused at startup.
    - `siteTimezone` is added to `GET /api/v1/site` in M2.
    - Bodies over 64 KB get 413 with the Problem type `payload-too-large`.
15. **Proxy trust and HSTS.**
    - The Caddy override pins its network subnet and sets `TRUST_PROXY` to it, so only Caddy's `X-Forwarded-For` is believed in the reference setup.
    - No code reads the request's protocol or host; `PUBLIC_URL` is the only source.
    - The application sends HSTS when `PUBLIC_URL` is `https`, without `includeSubDomains`.
16. **`/healthz` shares its database check** (one in flight, reused for 2 seconds) and is never cached by clients.

**Review changes.** This revision settled the code and security review findings; nothing else changed:
- The route option for limits is `limit` (with `RouteLimit`, single or list); `route-rules` builds those limiters itself, refuses `config.rateLimit`, and the type declaration adds only `auth` and `limit`.
- "No body allowed" is a `preValidation` check on `POST`, `PUT`, `PATCH` and `DELETE` routes without a body schema; `GET` and `HEAD` with a body are refused in `onRequest`; tests for both, including the `GET` case.
- `ProblemError`, `problem.*`, `PROBLEM_SLUGS` (the full list of eleven) and `problemSlugForStatus` moved to `src/shared/problem.ts`; an "Import rules" table says who imports what; a 4xx without a slug becomes 400 `validation` without `errors`.
- `AppOptions` is defined; the HTTP layer receives its dependencies, the globals serve only code outside it; `serve` takes the app factory from `cli.ts`.
- Signal handlers are installed at the start of `serve`, with the before-`listen` behaviour (stop retrying, roll back, end the pool, exit 143) and an 8-second timer inside Docker's 10 seconds.
- `isDatabaseUnavailable` walks the `cause` chain.
- The CI compose check runs each case in a fresh directory with the `POSTGRES_*` and `PUBLIC_URL` variables removed from the environment.
- Decision 14 says the design follows ADR 0025 as proposed; the ADR is unchanged and stays `proposed`.
- `engines.node` becomes `22.x` (G1); the `dev` script keeps `concurrently … vite`.
- Test helpers, `stubAuthenticate` and the fixture routes live in `src/server/test/`, excluded from the build and the image (G11), with the lint exemption stated; `registerFeature` tells the `onRoute` hook each route's feature; feature routes are relative to `/api/v1` and `PUBLIC_ROUTES` is matched without the prefix; the shared hooks sit on the root instance.
- G2 and G4 name the README, CONTRIBUTING and `infrastructure.md` lines they change; a README section on proxy trust is added.
- The health body change and the rewrite of its two existing tests are stated; `GET /` keeps redirecting to `/admin`; `readVersion`'s path is given; `created_at` is converted from its string form; the "failed; nothing was applied" message wraps only migration statements; `x-ratelimit-*` headers are off on both plugin flags and `Retry-After` is set only by the error handler; `Vary: Origin` appears only with `CORS_ORIGINS`; the catch-all example is corrected; `audit` with a `null` actor writes no actor fields; the reserved query names are acknowledged and enforced at registration; `pagedQuerySchema` accepts digits only; the M2 extension points (`auth: 'session'`, the `Origin` check) are placed.
- Custom `err`, `req` and `res` serializers keep database messages, `detail`, parameters, URLs and addresses out of every log line, with tests for a failing parameterised insert and for an error inside the catch-all.
- Rate-limit keys use normalised addresses (IPv6 by /64), an explicit cache size of 10,000, and namespaced, normalised, bounded route keys; a test shows two addresses of one /64 share a counter.
- The Caddy override pins a subnet and sets `TRUST_PROXY`; lint forbids `request.protocol`, `request.host` and `request.hostname`.
- `limitAddress` (1200 per minute per address) runs in `onRequest` on the whole `/api/v1` scope.
- `/healthz` runs one check at a time, reuses its result for 2 seconds and sends `Cache-Control: no-store`.
- Lint forbids production imports from `test/`, and the image is checked for `dist/server/test`.
- The CSP adds `base-uri 'none'; form-action 'self'; object-src 'none'`; the application sends HSTS for an `https` `PUBLIC_URL`.
- The answers that skip `onSend` are listed; `reply.hijack()` and `reply.raw` are forbidden; `frameworkErrors` routes bad URLs through the catch-all.
- The migration transaction has a 5-minute `lock_timeout` with its own stop message.
- `viaTrustedProxy` checks the normalised peer against `TRUST_PROXY`; the 404/405 matcher escapes regular-expression characters; `.env.example` keeps recommending `openssl rand -hex 32`.

**Second review round.** The second code and security review found the following, settled here:
- Fastify's automatic `HEAD` routes get the route rules too, with a test that `HEAD` on an authenticated `GET` route answers 401 without calling the handler.
- The root not-found handler receives a `shellFallback` callback from `admin-static.ts` through `app.ts`.
- `frameworkErrors` calls the catch-all's responder and the header function directly, and writes the log line itself, instead of relying on `reply.send(error)`.
- The `err` serializer rebuilds a database error's `stack` from its `at` lines only (multi-line messages), and a `hooks.logMethod` keeps database messages out of `msg`; every error log call passes a fixed message.
- `@fastify/rate-limit` is registered (`global: false`) before the limiters, and `request.auth` is decorated with `null`.
- `@fastify/cors` runs with `strictPreflight: false`; preflights are not rate limited, by design.
- The health check's `SELECT 1` runs with `query_timeout` of 2 seconds, so a database that stops answering releases the pool client; `normaliseAddress` returns `unknown` for an IPv6 zone id or an absent `socket.remoteAddress`, without throwing.
- A signal that arrives while `createApp` or `listen` is under way lets `listen` finish and then closes, as in the normal shutdown.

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
