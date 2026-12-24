---
milestone: M5
status: accepted
date: 2026-12-17
---
# Importer and release: technical design

## Scope

M5 lets YOURLS users move to Shortforge with their links and click history, gives operators the commands they run in the container, checks every API answer against its contract, hardens the Compose deployment, completes the README, and measures and publishes the first release ([ADR 0019](../adr/0019-build-order.md), [ADR 0016](../adr/0016-yourls-importer.md)). It builds on [M1-foundation.md](M1-foundation.md), [M2-accounts-and-setup.md](M2-accounts-and-setup.md), [M3-links.md](M3-links.md) and [M4-redirects-and-statistics.md](M4-redirects-and-statistics.md) and uses their interfaces unchanged unless this document says otherwise: the startup steps and `runStartup`, `runMigrations`, `createLogger` and the `err` serializer, `audit()` and its allow list (which already holds the importer's fields), the string catalogue, `findUserByUsername(db, username)`, `resetPassword(db, username, password)` and `OPERATOR` (accounts), `createLinks().createLink` with its `tx`, `createdAt`, `clickCount`, `skipTitleFetch` and `audit: false` options, `findByKeyword(db, keyword)` and `findByUrl(db, url)` (links), `checkKeyword` and `checkUrlForm` (`src/shared/links.ts`), `createStats()` with `deriveClickFields(ip, userAgent, referrer)`, `recordClick(linkId, fields, { occurredAt, tx })` and `recordHistoricalDays(linkId, days, { tx })` (stats), `dayOf` (`src/shared/days.ts`), the scheduler step that only `serve` runs, `scripts/latency.ts` with `measureLatency`, the test helpers `expectContract`, `expectNoTrace`, the outbound-connection guard, the authentication matrix and the e2e set-up.

M5 starts once every M4 issue has merged. It covers eight issues, numbered here in dependency order; the rest of the document calls them "issue 1" to "issue 8":

1. **#26 Operator commands: migrate, reset password and import.**
2. **#59 Import command, read-only MySQL reader, MariaDB fixture and CI service.**
3. **#32 Contract tests across features, absence of YOURLS formats and YOURLS mapping.**
4. **#60 Link import: batches, link rules, rename, idempotent re-runs, report and audit.**
5. **Deployment hardening: database role, container limits, IPv6, pinned version and image scan.** A tracker issue of its own, split from #29 (decision 19).
6. **#27 README: setup, configuration, backup, Privacy and GDPR, Moving from YOURLS.**
7. **#61 Click import, orphans and the README section "Moving from YOURLS".**
8. **#29 Release checks: memory, latency and image on the reference VM size.**

After issue 8 the maintainer merges the release pull request (`package.json` and `.env.example` at `1.0.0`) and pushes the tag `v1.0.0`; the release workflow of issue 8 checks, scans and publishes it.

**Out of scope:** an import screen in the admin app ([ADR 0016](../adr/0016-yourls-importer.md)); importing YOURLS users, passwords, options or plugin data; a JSON report or report file; `frame-ancestors` (done in M4); the API reference page, QR codes and the other additions (M6).

**Screens.** None. M5 adds and changes no screen, so there are no mockups. The importer is a command, the README is a document, and the contract suite is a test.

### Duties taken over from M4

M4 recorded these requirements; this design meets them in the places named:
- **Importer.** It calls `deriveClickFields`, `recordClick(linkId, fields, { occurredAt, tx })` and `recordHistoricalDays(linkId, days, { tx })` on the object `createStats` returns, built once by `compose.ts`, and never writes the statistics tables itself ("Clicks of an imported link").
- **Operator commands** run startup steps 1 to 3 only and never create the scheduler or the listener; their tests assert it ("Operator command preparation").
- **Release checks.** `scripts/latency.ts` runs against the image with the Compose limits, with the 50 ms target at the server ("Release check").
- **README.** "Privacy and GDPR" repeats and completes the click facts M4 wrote under "What a click stores" ("README").

### Review findings carried into M5

Earlier milestone reviews left these findings open; each lands in one issue:

| Finding | Issue | Where |
|---|---|---|
| The application connects to PostgreSQL as the superuser; it should use its own non-superuser role, created by an init script, and receive only the variables it needs | 5 | "Deployment" |
| Container hardening in Compose: `read_only`, `cap_drop`, `no-new-privileges`, `pids_limit` | 5 | "Deployment" |
| IPv6 on the Caddy network | 5 | "Deployment" |
| CI's PostgreSQL image pinned by digest | 5 | "Deployment", CI |
| Image vulnerability scan and SBOM | 5 (scan), 8 (SBOM on release) | "Deployment", "Release check" |
| npm and yarn removed from the runtime image | 5 | Dockerfile |
| A pinned image tag instead of `latest` | 5 | `compose.yaml`, `.env.example` |
| CLI crash handlers logging through the serializer | 1 | "Crash handlers" |
| `TRUST_PROXY` guidance | 6 | README "Running behind a proxy" |
| README privacy notes: referrer hosts can still identify; backups and retention | 6 | README "Privacy and GDPR" |
| `frame-ancestors` everywhere | done in M4 | — |

### Requirements recorded for M6

- **API reference page.** The YOURLS mapping lives in `docs/yourls-api-mapping.md` (issue 3); the reference page renders or links it and does not keep a second copy.
- **New endpoints** (QR code, title preview) add their row to the contract sweep's case table, which fails until they do (issue 3).

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and the import rules of M1 to M4. One module is new: `importer`, which owns no table and is the only code that talks to MySQL or MariaDB ([ADR 0016](../adr/0016-yourls-importer.md)). The operator commands live next to `cli.ts` and `compose.ts`, because they combine modules and operations may not import accounts. New and changed files only:

```
src/server/
  cli.ts                            issue 1: crash handlers, the command table, signals for the import
  run-cli.ts                        issue 1: runCli dispatches serve, migrate, user:reset-password,
                                    import-yourls and help
  compose.ts                        issue 2: createImportDeps (links and stats bound once, as for serve)
  commands/                         new (issue 1): the operator commands; may import every module's index
    context.ts                      withCommandContext: steps 1 to 3, run, close the pool
    migrate.ts                      runMigrate
    reset-password.ts               runResetPassword, parseResetArgs
    password-input.ts               readHiddenTwice (terminal), readPasswordLine (stdin)
  importer/                         new module (issues 2, 4, 7)
    index.ts                        runImportCommand, ImportIo, ImportDeps, parseImportArgs
    args.ts                         issue 2: parseImportArgs (pure)
    source-url.ts                   issue 2: parseSourceUrl (pure): mysql:// URL, TLS and password rules
    source.ts                       issue 2: openYourlsSource, SourceError; the only file that imports mysql2
    mapping.ts                      issues 4, 7: baseClicks, cutTitle, printable, safeCode, chooseCountry,
                                    referrerOf, parseYourlsTime, skipReasonOf (pure)
    dry-run.ts                      issue 4: DryRunLedger (keywords and URL hashes "created" so far)
    run.ts                          issue 2: the shell (owner, connect, schema, counts);
                                    issue 4: batches, links and the rename pass; issue 7: clicks, orphans
    report.ts                       issue 4: ImportTotals, formatReport, formatProgress (pure);
                                    issue 7: the click lines
  operations/
    startup.ts                      issue 1: prepareCommand and COMMAND_STEPS; steps 1 to 3 shared with serve
    crash.ts                        issue 1: installCrashHandlers
    logger.ts                       issue 1: the err serializer drops the messages of driver, network and
                                    TLS errors at every cause level
    config.ts                       issue 6: exports VARIABLE_NAMES for the README test
    index.ts                        issue 1: prepareCommand, CommandContext, COMMAND_STEPS,
                                    installCrashHandlers; issue 6: VARIABLE_NAMES
  test/
    yourls.ts                       issue 2: YOURLS DDL (current and upgraded), createYourlsFixture,
                                    yourlsEngines, skipWithoutMysql; issues 4, 7: STANDARD_FIXTURE;
                                    issue 8: generateYourlsData
    fake-mysql.ts                   issue 2: a mysql2 test server that asks for mysql_clear_password
    import.ts                       issue 4: importDeps for a test database, runImportForTest (captured io)
  api-contract.integration.test.ts  issue 3: the contract sweep
  yourls-absence.integration.test.ts issue 3: removed YOURLS formats and fields
  operations/readme.test.ts         issue 6: README and .env.example against the configuration schema
  docs-links.test.ts                issue 3 (mapping rows), issue 6: documentation links and anchors
  operations/deployment.test.ts     issue 5: Compose keys, hardening, environment lists, digests,
                                    the init script, pinned actions
initdb/10-shortforge-role.sh        issue 5: the database role, bind-mounted read-only into PostgreSQL
scripts/
  latency.ts                        issue 8: measureLatency accepts a list of keywords
  release-check.ts                  issue 8: the release check (command line)
  release-check/evaluate.ts         issue 8: evaluateReleaseCheck (pure), thresholds
  release-check/stack.ts            issue 8: Compose, setup, memory sampling, log reading, clean-up
docs/
  yourls-api-mapping.md             issue 3: YOURLS API calls and their Shortforge equivalents
  architecture/infrastructure.md    issue 5: roles, hardening, IPv6; issue 8: release steps, the tag
                                    ruleset, immutable releases, the `release` environment
Dockerfile                          issue 5: npm, npx, yarn and corepack removed from the runtime stage
compose.yaml                        issue 5: roles and init script, explicit environment, hardening,
                                    required SHORTFORGE_VERSION
compose.caddy.yaml                  issue 5: IPv6, Caddy hardening and memory limit, TRUST_PROXY
compose.dev.yaml                    issue 2: mariadb and mysql services under the `importer` profile
compose.import.yaml                 issue 7: host.docker.internal for an importer run
compose.import-network.yaml         issue 7: joins the importer run to the YOURLS database's network
compose.release-check.yaml          issue 8: one CPU per service, the YOURLS source database
.env.example                        issue 5: new database variables, SHORTFORGE_VERSION;
                                    issue 2: the development source databases
.grype.yaml                         issue 5: scan settings and accepted exceptions (empty at first)
.github/workflows/ci.yml            issue 2: MariaDB and MySQL services in `test`; issue 5: job-scoped
                                    database variables, digests, image scan, Compose overlays, the
                                    Caddy check, role checks; issue 1: command smoke steps
.github/workflows/release.yml       issue 8: jobs `verify` and `publish`
.github/workflows/release-check.yml issue 8: the same check by hand on any branch (workflow_dispatch)
package.json                        issue 2: mysql2; issue 5: yaml (dev); issue 8: release:check script
eslint.config.js                    issue 2: importerModule pattern, mysql2 only in importer/source.ts
README.md                           issues 1, 3, 5, 6, 7 (see "README")
```

**importer** owns the command `import-yourls`: its arguments, the read-only connection to the YOURLS database, the batches, the mapping of YOURLS rows to calls of links and stats, the report and the `import.completed` audit event. It writes PostgreSQL only through `links.createLink`, `stats.recordClick` and `stats.recordHistoricalDays`; it reads it only through `findByKeyword`, `findByUrl` and `findUserByUsername`. It stores nothing between runs: a link with the same keyword and the same long URL, or a link of the owner with the same URL and creation time, means "imported".

**commands** holds `migrate` and `user:reset-password`, and `withCommandContext`, which every operator command uses: it runs the startup steps 1 to 3 through `prepareCommand` of operations, runs the command, and closes the pool.

**operations** gains `prepareCommand` (steps 1 to 3 for commands, logging to stderr, [ADR 0031](../adr/0031-logging-health-and-operator-command-output.md)), the crash handlers, and the serializer rules for driver, network and TLS errors.

**links, stats, accounts and api** are unchanged.

### New public exports

| Module | `index.ts` adds |
|---|---|
| `importer` (new) | `runImportCommand`, `parseImportArgs`, `ImportIo`, `ImportDeps`, `ImportExitCode` |
| `operations` | `prepareCommand`, `CommandContext`, `COMMAND_STEPS`, `installCrashHandlers`, `VARIABLE_NAMES` |
| `compose.ts` | `createImportDeps` |

### Import rules

The M4 table holds, with these additions:

| File | May import | Never imports |
|---|---|---|
| `src/server/importer/**` | `src/shared`, its own files, `../operations/index.js`, `../links/index.js`, `../stats/index.js`, `../accounts/index.js`, `drizzle-orm`, `node:*`; `mysql2` only in `source.ts` | deep paths of other modules, `api`, `redirect`, `app.ts`, `cli.ts`, `compose.ts`, `src/server/test` |
| `src/server/commands/**` | `src/shared`, `../operations/index.js`, `../accounts/index.js`, `../importer/index.js`, `node:*` | deep module paths, `app.ts`, `src/server/test` |
| `src/server/cli.ts`, `compose.ts` | also `./commands/*.js`, `./importer/index.js` | deep module paths |
| every other module | as in M4 | `importer`, `commands` |
| `scripts/release-check*` | `../src/server/test/yourls.js` (the data generator), `./latency.js`, `node:*`, `mysql2` | the application's modules |

ESLint (issue 2): an `importerModule` pattern joins the catch-all, so other modules reach it only through `index.js`, and `links`, `stats`, `accounts`, `operations`, `api` and `redirect` refuse it; `mysql2` is refused everywhere except `src/server/importer/source.ts`, `src/server/test/yourls.ts`, `src/server/test/fake-mysql.ts` and `scripts/**`. The lint fixture test gains: `links` importing the importer fails; `importer/run.ts` importing `mysql2` fails; `importer/run.ts` importing `../links/create.js` fails.

### Dependencies added in M5

| Package | Kind | Reason |
|---|---|---|
| `mysql2` (MIT), exact version, at least the first release that has the `disableEval` option and therefore above the fixes of its 2024 code-injection and prototype-pollution advisories (3.9.8) | runtime | Reads the YOURLS database ([ADR 0016](../adr/0016-yourls-importer.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)); used by the importer command only, issue 2. `deployment.test.ts` fails on a lower locked version |
| `yaml` (ISC) | development | Reads the Compose files and workflows in `deployment.test.ts`, issue 5 |

Grype and Syft run as GitHub Actions pinned by commit, with their tool versions named in the workflow, not as packages ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)). `mysql2` appears in the About screen's third-party list automatically.

## Diagram

```mermaid
flowchart LR
    operator([Operator: docker compose run --rm shortforge ...])
    cli[cli.ts and runCli]
    prep[operations prepareCommand: config, PostgreSQL and migrations, settings]
    migrate[commands migrate]
    reset[commands user:reset-password]
    imp[importer runImportCommand]
    source[importer source: one read-only connection, one snapshot]
    yourls{{YOURLS MySQL or MariaDB: prefix_url, prefix_log}}
    links[links: findByKeyword, findByUrl, createLink]
    stats[stats: deriveClickFields, recordClick, recordHistoricalDays]
    accounts[accounts: findUserByUsername, resetPassword]
    pg[(PostgreSQL: links, click_events, click_daily, users, sessions)]
    out([stdout: report, migration names, confirmations])
    err([stderr: messages, progress, JSON log lines, import.completed])
    verify[release job verify: build, check, scan, SBOM]
    publish[release job publish: push, attest, release]
    stack[Compose stack with limits: Caddy, shortforge, db]
    gh{{GitHub release and GHCR}}
    operator --> cli
    cli --> prep
    cli --> migrate
    cli --> reset
    cli --> imp
    prep --> pg
    reset --> accounts
    imp --> source
    source -- SELECT only --> yourls
    imp --> accounts
    imp --> links
    imp --> stats
    links --> pg
    stats --> pg
    accounts --> pg
    imp --> out
    imp --> err
    verify --> stack
    verify -- saved image and results --> publish
    publish --> gh
```

## Interfaces

### Command line (issue 1)

`bin/shortforge` runs `dist/server/cli.js` with the arguments. `cli.ts` first calls `prepareProcess` (Node.js version, `TZ=UTC`, as M1), then `installCrashHandlers(process)`, then `runCli`:

```ts
// run-cli.ts
export interface CliDeps {
  serve(): Promise<number>;
  migrate(): Promise<number>;
  resetPassword(args: readonly string[]): Promise<number>;
  importYourls(args: readonly string[]): Promise<number>;
  usage: string;                                   // t('cli.usage')
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}
export function runCli(args: readonly string[], deps: CliDeps): Promise<number>;
```

| Arguments | Action | Exit code |
|---|---|---|
| none, or `serve` | `deps.serve()` (M1 to M4, unchanged) | its code |
| `migrate` | `deps.migrate()` | 0 or 1 |
| `user:reset-password ...` | `deps.resetPassword(rest)`; the command checks its own arguments | 0, 1 or 2 |
| `import-yourls ...` | `deps.importYourls(rest)`; everything after the name goes to the importer unchanged | 0, 1 or 2 |
| `help`, `--help`, `-h` | the usage on stdout | 0 |
| `serve` or `migrate` with more arguments, anything else | the usage on stderr | 2 |

`t('cli.usage')`:

```
Usage: shortforge <command>
  serve                                  Run the server (default)
  migrate                                Apply pending database migrations
  user:reset-password USERNAME [--password-stdin]
                                         Set a new password and end the user's sessions
  import-yourls --owner USERNAME [options]
                                         Import links and clicks from a YOURLS database
                                         (shortforge import-yourls --help for the options)
```

`cli.ts` exits with the code `runCli` returns.

### Operator command preparation (operations, issue 1)

```ts
export const COMMAND_STEPS = ['config', 'database', 'settings'] as const;
export interface CommandContext {
  config: Config;
  logger: Logger;          // JSON lines on stderr
  database: Database;
  applied: string[];       // the `applied` list of runMigrations in step 2, in order
  version: string;
}
/** Steps 1 to 3 of the startup sequence; reports a failure itself and answers null. */
export function prepareCommand(options: {
  env: NodeJS.ProcessEnv;
  /** Where the logger and the step messages write. Default pino.destination(2). */
  logStream?: pino.DestinationStream;
  signal?: AbortSignal;
}): Promise<CommandContext | null>;
```

- `startup.ts` keeps one implementation of the first three steps; `serve` and `prepareCommand` both call it, and the database step hands back the `applied` list of `runMigrations`. `prepareCommand` runs exactly `COMMAND_STEPS`: it never generates a setup token, never builds the app, never listens and never creates the scheduler.
- **Logs go to stderr** ([ADR 0031](../adr/0031-logging-health-and-operator-command-output.md), which supersedes ADR 0013): the logger is `createLogger(config.logLevel, logStream)`, so stdout carries only the command's result (migration names, the confirmation, the import report) and can be piped to a file. `serve` still logs to stdout.
- The warnings of step 1 about `TRUST_PROXY` and an `http:` `PUBLIC_URL` concern the HTTP server and are written by `serve` only.
- A failure prints what M1 prints for the same step (the configuration message naming the variables, the database and migration messages) on stderr and answers `null`; the command then exits 1.
- `withCommandContext(run)` (`commands/context.ts`) calls `prepareCommand`, then `run(context)`, and closes the pool in `finally`. It installs no signal handler: a `SIGINT` during `migrate` ends the process, and PostgreSQL rolls back the open migration transaction.

### Crash handlers and the serializer (operations, issue 1)

`installCrashHandlers(proc)` registers `uncaughtException` and `unhandledRejection` handlers for every command, `serve` included. Each writes one `fatal` line `process.crashed` with `{ err }` through the current logger, or, before step 1 has made one, one JSON line `{"level":60,"msg":"process crashed","err":…}` built with `serializeErr` on stderr; then it exits with 1. The error goes through the serializer like any other, never as raw text.

The `err` serializer (M1) decides **for each level of the cause chain separately** whether the message is kept. It drops the message, keeping class, code and the `at` lines of the stack, when the error at that level:
- is a database error (M1's rule);
- comes from `mysql2` (it has `sqlState`, `sqlMessage`, or `errno` with `fatal`), whose message can hold the MySQL user and host;
- has a `fatal` property, or any of the properties `host`, `hostname`, `address`, `port` or `syscall` (Node.js network and system errors: `connect ECONNREFUSED 10.0.0.5:3306`);
- has a code starting with `ERR_TLS_`, `ERR_SSL_`, `ECONN`, `EAI_` or `ETIMEDOUT` (TLS errors such as `ERR_TLS_CERT_ALTNAME_INVALID`, whose message reads "Host: db.example.internal. is not in the cert's altnames").

A code is logged only when it matches `^[A-Za-z0-9_.-]{1,64}$`. The importer adds a second line of defence: no driver error ever leaves `source.ts` (see `SourceError`).

### `shortforge migrate` (issue 1)

After `prepareCommand` (whose step 2 applies the migrations): prints each tag of `applied` on its own line on stdout, or `Nothing to apply` when the list is empty, and exits 0. Any failure of the preparation exits 1 with M1's message. `docker compose run --rm shortforge migrate` works against the Compose database.

### `shortforge user:reset-password` (issue 1)

```
shortforge user:reset-password USERNAME [--password-stdin]
```

1. **Arguments** (`parseResetArgs`): exactly one username and at most the flag `--password-stdin`; anything else exits 2 with the usage `t('commands.resetUsage')`. A password is never an argument: there is no flag for it.
2. **Preparation**: `withCommandContext`.
3. **The user**: `findUserByUsername(db, username)`; unknown prints `No user is named {username}.` on stderr (the name through `printable`, see below) and exits 1, before any password is asked.
4. **The password**:
   - without the flag: stdin must be a terminal, else exit 2 with `No terminal to ask for the password: use --password-stdin.`. Two prompts on stderr, `New password: ` and `Repeat the new password: `, read in raw mode without echo; Enter ends one; Ctrl-C prints `Cancelled.` and exits 1. Two different answers print `The passwords do not match.` and exit 1;
   - with the flag: one line from stdin, at most 4 KiB (a longer line exits 1 with `The password is too long.`), without its line end (`\n` or `\r\n`). Use it with `docker compose run --rm -T`.
5. **The reset**: `resetPassword(db, username, password)` (M2): the same password rule as everywhere, a new hash, every session of the user deleted, API keys kept, audit event `user.password_reset` with the actor `operator` (on stderr). A `ProblemError` of kind `validation` prints its field message from the catalogue and exits 1; `not-found` (the user was deleted meanwhile) exits 1 as in step 3.
6. **Success**: `Password changed. All sessions of the user were ended.` on stdout, exit 0.

The password is held in one string for the call and is never printed, logged or put in an error.

**Shared output helpers** (`importer/mapping.ts`, also used by the commands): `printable(text, max)` writes every character outside letters, digits, `_`, `-` and `.` as `\u{hex}` and cuts the result to `max` characters, so stored or typed text cannot send terminal control sequences; `safeCode(value)` answers the value when it matches `^[A-Z0-9_]{1,64}$`, else `unknown`.

### `shortforge import-yourls` (issues 2, 4, 7)

```ts
export type ImportExitCode = 0 | 1 | 2;
export interface ImportIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
  env: Readonly<Record<string, string | undefined>>;
  /** Aborted by the first SIGINT or SIGTERM: the open batch is rolled back. */
  signal?: AbortSignal;
}
export interface ImportDeps {
  db: Db;
  config: Config;
  links: Pick<Links, 'createLink'>;
  stats: Pick<Stats, 'deriveClickFields' | 'recordClick' | 'recordHistoricalDays'>;
  log: Logger;
  /** Test seam. Default () => new Date(). */
  now?: () => Date;
  /** Test seam. Default openYourlsSource (source.ts). */
  openSource?: (options: SourceOptions) => Promise<YourlsSource>;
  /** Test seam: called after each batch with the batch number (the lock test reads pg_locks here). */
  afterBatch?: (batch: number) => Promise<void>;
}
/**
 * Parses the arguments (exit 2 before anything is connected), then calls `prepare` (startup steps
 * 1 to 3 and the composition; null means it failed and reported it), then imports. Never throws
 * and never calls process.exit.
 */
export function runImportCommand(
  argv: readonly string[],
  io: ImportIo,
  prepare: () => Promise<ImportDeps | null>,
): Promise<ImportExitCode>;
```

In `cli.ts`, `importYourls(args)` builds an `AbortController`: the first `SIGINT` or `SIGTERM` aborts it and prints `Stopping: rolling back the open batch.` on stderr; a second one exits at once with 130. `prepare` is `withCommandContext` plus `createImportDeps(context)` from `compose.ts`, which calls `createLinks({ db, config })` and `createStats({ db, config, log })` exactly as the server's composition does; the pool is closed after `runImportCommand` returns.

#### Arguments (`args.ts`, `source-url.ts`, issue 2)

| Argument | Meaning | Default and rule |
|---|---|---|
| `--mysql-url URL` | The YOURLS database: `mysql://USER@HOST[:PORT]/DATABASE[?ssl=required\|verify[&ssl-ca=PATH]]` (`mariadb://` is accepted too) | Else the environment variable `YOURLS_MYSQL_URL`; the flag wins when both are set. One of the two is required. **No password**, in either |
| `YOURLS_MYSQL_PASSWORD` (environment only) | The password | Never a flag, never in a URL |
| `--prefix P` | The YOURLS table prefix | `yourls_`; letters, digits and `_` only, at most 64 characters; an empty prefix (`--prefix ""` or `--prefix=`) is allowed |
| `--owner USERNAME` | The Shortforge user every imported link belongs to | Required; must exist; the import never creates users |
| `--dry-run` | Run every rule and print the report; write nothing | Off |
| `--on-conflict skip\|rename` | A link whose keyword cannot be used | `skip` |
| `--batch-size N` | Links per batch (one PostgreSQL transaction each) | 100; a whole number from 1 to 1,000 written in digits |
| `--help`, `-h` | The importer's usage on stdout, exit 0 | — |

Flags take their value as the next argument or after `=`; a flag given twice is a usage error. Every usage error prints one line naming the argument and the rule, then the importer usage, on stderr, and exits 2 before anything is connected:

| Case | Message |
|---|---|
| no URL in the flag or the environment | `Give the YOURLS database with --mysql-url or YOURLS_MYSQL_URL.` |
| a password in the URL (flag or environment) | `Do not put the password in the URL: set YOURLS_MYSQL_PASSWORD instead.` |
| URL not parseable, scheme other than `mysql:` or `mariadb:`, no user, no host, no database name, a path deeper than the database name, a query parameter other than `ssl` and `ssl-ca`, `ssl` other than `required` or `verify`, `ssl-ca` without `ssl=verify` or not an absolute path | `The YOURLS database URL is not valid: {rule}.` with one fixed rule text (`use mysql://user@host:port/database`, `the database name is missing`, `unknown parameter {name}`, `ssl must be required or verify`, `ssl-ca needs ssl=verify and an absolute path`) |
| `ssl=required` for a host that is not a loopback or private address, a name without a dot (a Docker service), `localhost` or `host.docker.internal` | `ssl=required does not check the server's certificate: use ssl=verify for {host kind}.` (`a public address` or `a domain name`; the host itself is not printed). A name that passes is only a candidate: the source confirms it by resolving it before connecting (see "Local hosts are decided by their addresses") |
| `--prefix` with another character or over 64 characters | `--prefix may hold only letters, digits and _, at most 64 characters.` |
| `--batch-size` out of range or not digits | `--batch-size must be a whole number from 1 to 1,000.` |
| `--on-conflict` with another value | `--on-conflict must be skip or rename.` |
| `--owner` missing or empty | `--owner is required.` |
| an unknown flag | `Unknown argument {name}.`, where `{name}` is the part before any `=` through `printable(…, 40)`, so a value typed after `=` is never echoed |
| an argument that is not a flag | `Unexpected argument at position {n}.` (the text itself is not echoed) |

The user and database name are percent-decoded; the port defaults to 3306. `ssl=verify` encrypts and checks the certificate and the host name against Node's trusted authorities, or against the file named by `ssl-ca` (mounted into the container with `docker compose run -v PATH:/run/yourls-ca.pem:ro`); an unreadable `ssl-ca` file exits 1 with `The ssl-ca file cannot be read.`. `ssl=required` encrypts without checking and is accepted only for the local hosts above, with a warning on stderr, and only when every address the host resolves to is loopback or private (below). Without `ssl` the connection is not encrypted; the README says to use that only on the same machine, a Docker network or a tunnel, and the importer refuses it before connecting when the host resolves to any address that is not loopback or private (`PLAINTEXT_PUBLIC`; amendment, [ADR 0032](../adr/0032-trust-proxy-defaults-to-none.md)). **No text the importer prints, logs or audits contains the URL, the host, the user, the password or the database name.**

#### Connection and reading (`source.ts`, issue 2)

`openYourlsSource(options)` opens one `mysql2` connection (the promise API) with:

| Option | Value |
|---|---|
| `connectTimeout` | 10,000 ms |
| `timeout` (each query) | 60,000 ms: a statement that has not answered by then fails with `SourceError('PROTOCOL_SEQUENCE_TIMEOUT')` and the run stops as for any source error mid-run; the connection is dropped, because the server may still answer that statement (amendment: the first draft had no limit, so a hung source could hold the open batch for ever) |
| `multipleStatements` | `false` |
| local files | off (`flags: ['-LOCAL_FILES']`, no `infileStreamFactory`) |
| `charset` | `utf8mb4` |
| `dateStrings` | `true`: `TIMESTAMP` and `DATETIME` values arrive as `YYYY-MM-DD HH:MM:SS` text, never converted by the driver |
| `rowsAsArray` | `true`: rows are arrays read by position, so no column name of the source becomes an object key |
| `disableEval` | `true`: the driver builds no parser code at run time |
| `supportBigNumbers` | `true` (`clicks` is an unsigned 32-bit number; `COUNT(*)` results are converted with `Number()`) |
| `ssl` | absent; `{ rejectUnauthorized: false }` for `required`; `{ rejectUnauthorized: true, ca? }` for `verify` |
| `allowPublicKeyRetrieval` | `true` only when there is no TLS **and** every address the host resolves to is a loopback or private address (see "Local hosts are decided by their addresses"); otherwise `false`. A remote host without `ssl` is now refused before connecting (`PLAINTEXT_PUBLIC`, ADR 0032); the driver's refusal (`PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, exit 1 with `The server asks for the password over an unencrypted connection to a remote host: use ssl=verify.`) remains only as a fallback (amendment: the first draft assumed the driver fetches the key over any plain connection; `mysql2` 3.27 refuses that unless asked) |
| `authPlugins` | `mysql_clear_password` replaced by a function that throws `SourceError('AUTH_PLUGIN_REFUSED')`, so a server (or a machine in the middle) that asks for the password in clear text gets nothing; `caching_sha2_password`, `mysql_native_password` and `sha256_password` keep the driver's own handling |

**Local hosts are decided by their addresses** (amendment, from the security review of the README issue: the first rule took every name without a dot for a Docker service, but the resolver's search domains can send such a name to a remote machine, which would then receive the server key request and the password over a plain connection). Without `ssl=verify`, `openYourlsSource` resolves the host first (`dns.lookup` with every address; a test seam `resolveHost` replaces it) and calls the host local only when every address is IPv4 loopback, private (`10/8`, `172.16/12`, `192.168/16`) or link-local, IPv6 loopback, unique local (`fc00::/7`) or link-local, or a mapped IPv4 address of those, in dotted or hex form (`::ffff:10.0.0.5`, `::ffff:a00:5`; the address is normalised by the URL parser first) (`isLocalAddress`, `source-url.ts`). The lookup counts against the 10-second connect timeout: one that has not answered by then is `SourceError('ETIMEDOUT')` (the open step, lookup and connection, is not raced against `SIGINT`; it ends within that limit). The connection then goes only to the addresses that were checked (a `net.connect` stream whose lookup answers those addresses), so a second lookup cannot lead elsewhere. A lookup failure or an empty answer is `SourceError` with the resolver's code (`ENOTFOUND`, `EAI_AGAIN`); `ssl=required` for a host with any address that is not local is `SourceError('SSL_REQUIRED_PUBLIC')`, printed as `ssl=required does not check the server's certificate: use ssl=verify for a host that resolves to a public address.`, exit 1 (`connection`). The URL check of `parseSourceUrl` stays as the first, syntactic filter (`mayBeLocalHost`). `ssl=verify` is not resolved by the importer: the driver connects by name, which the certificate check needs, and never fetches the key.

**Plain connections to remote hosts are refused** (amendment, [ADR 0032](../adr/0032-trust-proxy-defaults-to-none.md): without `ssl` the importer sent the reader's login and the whole click log in clear text to any host). When no `ssl` option is set and the resolved target is not local by the rule above, `openYourlsSource` throws `SourceError('PLAINTEXT_PUBLIC')` before connecting. The run exits 1 with `The host resolves to a public address and no ssl is set, so the connection would not be encrypted: use ssl=verify.` Local and private hosts still connect without `ssl`.

Every statement goes through `connection.query` (the text protocol: values escaped by the driver; `LIMIT` numbers are validated integers written into the statement), not prepared statements, so `LIMIT` behaves the same on MySQL 8.4 and MariaDB and the general query log shows each statement as one `Query`.

After connecting it runs `SET SESSION TRANSACTION READ ONLY` and `START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT`, and keeps that one transaction until the end, so an import of a live YOURLS sees one consistent state and this connection cannot change anything. Then it issues only `SELECT` statements. The session time zone is **not** changed: YOURLS writes its link times as UTC text into a `TIMESTAMP` column without setting a session time zone, so MySQL converted them with the server's default zone; reading with that same default gives back the text YOURLS wrote. `click_time` is a `DATETIME` and is never converted. Both are then read as UTC.

**`SourceError`.** Every failure inside `source.ts` (connection, TLS, authentication, a query, the connection's `error` event) is caught there and rethrown as `new SourceError(code)`, where `code` is `safeCode(driverError.code)`; it has no `cause` and its message is the fixed text `YOURLS source error`, so no driver message, host or user can reach a log line, an error text or the crash handler.

```ts
export class SourceError extends Error { readonly code: string }
export interface YourlsLink { keyword: string; url: string; urlLength: number; title: string | null; timestamp: string; clicks: number }
export interface YourlsClick { clickId: number; clickTime: string; referrer: string; userAgent: string; ipAddress: string; countryCode: string }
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
```

The tables are `` `<prefix>url` `` and `` `<prefix>log` `` (the prefix is checked, then put between backticks). The options table is never read. `checkSchema` reads `information_schema.COLUMNS` (with aliases, so the result is the same on MySQL and MariaDB) for both tables and needs: `url` (`keyword`, `url`, `title`, `timestamp`, `clicks`) and `log` (`click_id`, `click_time`, `shorturl`, `referrer`, `user_agent`, `ip_address`, `country_code`); `url.ip` is not read. It also reads the character set and collation of `url.keyword` and `log.shorturl`:
- `url.keyword` must be at most 100 characters wide (`CHARACTER_MAXIMUM_LENGTH`); a wider column is refused with `The keyword column of {prefix}url is longer than 100 characters. Upgrade YOURLS to 1.8 or later before importing.` and exit 1, because the keyword is read cut to 101 characters;
- `url.keyword` must have a `_bin` collation (YOURLS 1.7 and later converted it to `utf8mb4_bin`); otherwise `The keyword column of {prefix}url is not case-sensitive. Upgrade YOURLS to 1.8 or later before importing.` and exit 1;
- `log.shorturl` may be `varchar(100) BINARY` (installed by YOURLS 1.8 to 1.10, `utf8mb4_bin`) or the `varchar(200)` of tables upgraded from older versions, in the database's old character set and a case-insensitive collation. Its character set `CS` (checked against `^[a-z0-9]{1,32}$`; another value is the schema problem `shorturl-charset`: `The shorturl column of {prefix}log has a character set the importer cannot match exactly.`, exit 1) is used to build the exact match below.

The statements (`p_` stands for the prefix; `?` are values escaped by the driver; values are cut in SQL, so a huge row never reaches the process):

```sql
SELECT COUNT(*) FROM `p_url`;

SELECT LEFT(keyword, 101), LEFT(TRIM(url), 2049), CHAR_LENGTH(TRIM(url)), LEFT(title, 1000),
       `timestamp`, clicks
  FROM `p_url` WHERE keyword > ? ORDER BY keyword LIMIT 100;      -- the first page has no WHERE

SELECT LEFT(keyword, 101), LEFT(TRIM(url), 2049), CHAR_LENGTH(TRIM(url)), LEFT(title, 1000),
       `timestamp`, clicks
  FROM `p_url` WHERE keyword = ? AND CHAR_LENGTH(keyword) = CHAR_LENGTH(?);   -- readLink

-- the exact match of a log row to a keyword K:
--   shorturl = K                                         (uses the index)
--   AND CHAR_LENGTH(shorturl) = CHAR_LENGTH(K)           (the collations ignore trailing spaces)
--   AND CAST(shorturl AS BINARY) = CAST(CONVERT(K USING CS) AS BINARY)
--                                                        (case, also in an upgraded case-insensitive table)

SELECT COUNT(*) FROM `p_log`
 WHERE <exact match of ?> AND click_time >= '1970-01-01 00:00:00';

SELECT click_id, click_time, LEFT(referrer, 200), LEFT(user_agent, 512), LEFT(ip_address, 45),
       LEFT(country_code, 2)
  FROM `p_log`
 WHERE <exact match of ?> AND click_time >= '1970-01-01 00:00:00' AND click_id > ?
 ORDER BY click_id LIMIT 1000;

-- a join, not NOT EXISTS: MariaDB caches a correlated subquery's result by the outer value, and
-- under PAD SPACE `abc ` and `abc` are one value, so `abc ` would be hidden from the count
SELECT COUNT(*) FROM `p_log` l
  LEFT JOIN `p_url` u ON u.keyword = l.shorturl AND CHAR_LENGTH(u.keyword) = CHAR_LENGTH(l.shorturl)
                     AND CAST(l.shorturl AS BINARY) = CAST(CONVERT(u.keyword USING CS) AS BINARY)
 WHERE u.keyword IS NULL;
```

**Bytes, not a `_bin` collation** (amendment found while building the click import): MySQL 8.4 merges `shorturl = CONVERT(K USING CS) COLLATE CS_bin` with the index lookup `shorturl = K` and drops it, so on an upgraded case-insensitive `log` table `COUNT(*)` of `abc` also counted `ABC` and `Abc` (the paged `SELECT` happened to answer right). Comparing the bytes of the column with the bytes of the keyword converted to the column's character set cannot be merged and is exact on both engines; the index lookup and the length term stay.

A keyword of 101 characters is longer than either system allows and is refused by the link rules as `keyword_invalid`. A trimmed URL of more than 2,048 characters (`CHAR_LENGTH`) is skipped as `url_too_long` by the importer itself, without calling `createLink` on the cut value; JavaScript's `trim()` then removes the remaining whitespace that MySQL's `TRIM` (spaces only) leaves. Rows whose `click_time` is a zero or pre-1970 date are not clicks the importer can place in time; they stay out of `countClicks` and `readClicks` and are covered by the link total (see `base` below).

A database user with `SELECT` on the two tables and nothing else is enough; `information_schema` shows such a user exactly the tables it may read.

#### The run (`run.ts`)

In order:

1. Parse the arguments (exit 2 on a usage error). Start the clock.
2. `prepare()`; `null` exits 1 (the preparation reported why: configuration, PostgreSQL, migrations or settings).
3. **Owner**: `findUserByUsername(db, owner)`; none prints `No Shortforge user is named {owner}.` (through `printable`) and exits 1 (`errorCode` `owner`).
4. **Connect** (`openSource`): a `SourceError` prints `Could not connect to the YOURLS database ({code}).` (`ER_ACCESS_DENIED_ERROR`, `ER_BAD_DB_ERROR`, `ECONNREFUSED`, `ETIMEDOUT`, `HANDSHAKE_SSL_ERROR`, `ERR_TLS_CERT_ALTNAME_INVALID`, `AUTH_PLUGIN_REFUSED`, …, or `unknown`) and exits 1 (`connection`).
5. **Schema**: a missing table prints `Table {prefix}url was not found. Check --prefix.`; a missing column prints `Column {column} of table {table} was not found. Upgrade YOURLS to 1.8 or later before importing.`; a keyword column that is not case-sensitive or wider than 100 characters, or a `shorturl` column with an unsupported character set, prints its message above; exit 1 (`schema`).
6. **Fix the run's constants**: `startedAt = now()`; `cutoff = startedAt − CLICK_RETENTION_DAYS × 86,400,000 ms` (whole days of 24 hours, as the retention task of M4 counts them; with `0` there is no cut-off and every click is an event); `total = countLinks()`.
7. **First pass**: batches (below) until `readLinks` answers fewer rows than the batch size.
8. **Rename pass** (only with `--on-conflict rename`): the links whose keyword could not be used, in batches.
9. **Orphans**: `countOrphans()`.
10. Print the report, write the audit event, close the source, exit 0.

Every failure writes the audit event and exits 1. A failure after step 5 still prints the report so far; one in steps 3 to 5 (owner, connection, schema) prints only its message and no report, because nothing has been read yet.

#### Batches and links (issue 4)

A batch is `--batch-size` links with their clicks, written in **one PostgreSQL transaction** (`db.transaction`) and committed at its end ([ADR 0004](../adr/0004-data-model-integrity.md)). Within it, each link runs through `createLink`, which uses a savepoint of that transaction, so a refused link leaves the batch usable. A batch holds at most one advisory lock per link it creates (the links decision's duplicate lock), so at most 1,000 and by default 100.

**Dry run** (`--dry-run`). Each batch runs exactly as in a real run, links and clicks included, and is **rolled back** instead of committed; no transaction spans batches, so no lock outlives its batch. A `DryRunLedger` (`dry-run.ts`) keeps what the rolled-back batches "created": the keywords, and the SHA-256 of each normalised URL (`checkUrlForm(url).normalized` from `src/shared/links.ts`), 32 bytes per link instead of the URL. Before `createLink`, a keyword in the ledger is `keyword_taken`, and, with duplicates off, a URL in the ledger is `url_duplicate`, exactly as a real run would find them in PostgreSQL. Clicks are read, classified and counted but `recordClick` and `recordHistoricalDays` are not called. The numbers equal a real run's; only the random keywords of renamed links differ.

Per link of the first pass, in keyword order:

1. `linksRead += 1`. `url`: the `LEFT(TRIM(url), 2049)` value, trimmed again in JavaScript; a `CHAR_LENGTH` above 2,048 is skipped as `url_too_long` here. `title`: `null` when YOURLS has `NULL` or an empty string, else the 1,000-character value cut once more to 1,000 code points (`cutTitle`, which keeps surrogate pairs whole); `createLink` then cleans it with the shared rule, so a long or dirty title is never refused. `createdAt = parseYourlsTime(link.timestamp)`: the text read as UTC; a zero or invalid value gives `1970-01-01T00:00:00Z`, so it stays the same on every run.
2. **Already imported?**
   - `findByKeyword(tx, keyword)` answers a link whose `url` equals `url` (the stored URL is the trimmed input, M3): skip as `already_imported`.
   - Otherwise, when the keyword cannot be used here (`checkKeyword(keyword)` refuses it, `findByKeyword` answered a link with another URL, or the dry-run ledger holds it): `findByUrl(tx, url)` with an entry whose `createdBy` is the owner's id and whose `createdAt` equals `createdAt` is the renamed result of an earlier run: skip as `already_imported`. Links this run created (their ids are kept for the run, the open batch included) are left out, so a link created a moment ago with the same URL and second is not taken for an earlier import. This check comes before `createLink`, so a re-run never reports such a link as `url_duplicate` (with duplicates off, `createLink` would answer `existing` for its URL) or as `keyword_taken`.
3. **Deferred rename**: with `--on-conflict rename`, a keyword that cannot be used is not tried now: the keyword joins the rename list and the link is handled in the rename pass. With `skip`, the link is skipped with `keyword_invalid`, `keyword_reserved` or `keyword_taken`.
4. **Counts**: `rows = countClicks(keyword)`; `base = max(0, link.clicks − rows)` (`baseClicks`). When `rows > link.clicks`, the link is listed under "total raised".
5. **Create**: `links.createLink({ url, keyword, title }, { actor: owner, createdAt, clickCount: base, skipTitleFetch: true, tx, audit: false })`. `createdBy` becomes the owner's id; no title is fetched and no outbound connection is made; no `link.created` event is written.
6. **Outcomes** (`skipReasonOf`):

   | `createLink` answer | Result |
   |---|---|
   | `created` | imported; its clicks follow (issue 7); in a dry run the keyword and URL hash join the ledger |
   | `existing` (duplicates off and the normalised URL is already present) | skipped, `url_duplicate` |
   | `LinkRefusal` `url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop` | skipped with that code; never renamed |
   | `LinkRefusal` `keyword_taken` (a race with a live creation) | as in step 3 |
   | `title_too_long` | cannot happen (step 1 cuts first); treated as an unexpected error |
   | anything else, `problem.unavailable` ("no free keyword") included | an unexpected error: the batch is rolled back (below) |

7. A skipped link imports none of its clicks; its `link.clicks` is added to "clicks of skipped links".

**The rename pass.** It runs after every link has been tried with its own keyword, so a random keyword can never take a keyword that a later YOURLS link needs. The rename list holds keywords only (at most 101 characters each). In batches of `--batch-size`, each keyword's row is read again with `readLink` from the same snapshot (a keyword it no longer finds cannot happen in one snapshot and is an unexpected error, never a silent drop), and steps 1, 4 and 5 run with `keyword` absent, so links draws a random keyword of `KEYWORD_LENGTH` characters ([ADR 0018](../adr/0018-random-generated-keywords.md)): `created` is imported and listed as `old -> new` with `linksRenamed += 1`, and its clicks are those of the **YOURLS** keyword; `existing` is `url_duplicate`; a URL refusal is that code. `linksRead` is not counted again.

Imported keywords keep their YOURLS values, case, hyphens and sequential values included. Two YOURLS links whose URLs differ only by `#fragment` are two links; two with the same normalised URL give one `url_duplicate`, unless `ALLOW_DUPLICATE_URLS` is true.

**Progress**: after each batch, one line on stderr: `Batch {n}: {read} of {total} links read, {imported} imported, {skipped} skipped, {clicks} clicks.`, and `Renaming: {done} of {count}.` in the rename pass (counts only).

**Failure and interruption.** An unexpected error (PostgreSQL unavailable, a constraint not mapped above, a `SourceError` in the middle, a thrown error from links or stats, `recordHistoricalDays` answering `false`) rolls back the open batch, prints `The import stopped on an error ({code}). Batches already committed are kept: run the same command again to continue.` where `{code}` is `safeCode` of a PostgreSQL SQLSTATE, a `SourceError` code or the error class, then the report so far, and exits 1 (`errorCode` `database`, `source` or `unexpected`). An aborted `io.signal` is checked before each link and between click pages, and every call to the source is raced against it, so a signal during a long statement does not wait for its answer (the source then drops its connection on close instead of waiting); it rolls back the open batch the same way, prints `The import was stopped. Batches already committed are kept: run the same command again to continue.` and exits 1 (`interrupted`). Committed batches stay; a re-run skips their links as `already_imported` (also those renamed) and continues.

#### Clicks of an imported link (issue 7)

For an imported link, still inside its batch transaction, the clicks of its **YOURLS** keyword are read page by page (`readClicks`, 1,000 at a time), so memory does not grow with the log:

- `occurredAt = parseYourlsTime(click.clickTime)` (UTC).
- **At or after the cut-off** (or always, with retention 0): an event.
  - `fields = stats.deriveClickFields(ipOrUndefined, userAgentOrUndefined, referrerOf(click.referrer))`, where an empty address or user agent is passed as `undefined`;
  - **country** (`chooseCountry`): the stored `country_code` when it matches `^[A-Za-z]{2}$` **before** it is upper-cased (so a value such as `ß`, which upper-cases to `SS`, is refused) and, upper-cased, is not one of the placeholder codes `EU`, `AP`, `XX`, `ZZ`; otherwise `fields.country` (the bundled database applied to the stored address); otherwise `null`;
  - **referrer** (`referrerOf`): `direct` (any case) or an empty value gives `undefined`; anything else goes to `deriveClickFields`, which keeps only an `http` or `https` host and treats an address or a private name as direct (M4). A referrer cut at 200 characters by YOURLS that no longer parses gives no host;
  - `stats.recordClick(linkId, fields, { occurredAt, tx })` (not in a dry run). `clicksEvents += 1`.
- **Before the cut-off**: `day = dayOf(occurredAt, SITE_TIMEZONE)`, counted in a map of the link. `clicksDaily += 1`.
- After the last page: `stats.recordHistoricalDays(linkId, [...days], { tx })` once (not in a dry run).
- The link's stored total ends at `base + rows`: the YOURLS counter, or the number of logged clicks when that is higher. `clicksTotalsOnly += base`.

The address, the user agent and the referrer of a click live only in the page being processed. They are never stored, logged, printed, put in an error or an audit field ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)). Live clicks and imported days of the same day add up.

#### Report (`report.ts`, issues 4 and 7)

Printed on stdout when the run ends, also after a failure or an interruption:

```
YOURLS import report (dry run: nothing was written)
Links read                        1,204
Links imported                    1,187   (of which renamed: 3)
Links skipped                        17   already_imported 0, url_scheme 2, keyword_reserved 1, url_duplicate 14
Clicks imported as events        48,210
Clicks folded into daily counts 121,930
Clicks only in link totals          205
Clicks of skipped links             340
Orphan clicks                        88
Totals raised above YOURLS            1 link
Duration                       00:03:12
```

- `(dry run: nothing was written)` appears only for a dry run; `Stopped early: the numbers cover the batches committed so far.` follows the title after a failure or interruption.
- The skip reasons appear in this fixed order, each with its count, only when it is above 0: `already_imported`, `url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop`, `keyword_invalid`, `keyword_reserved`, `keyword_taken`, `url_duplicate`.
- After the table, three lists, each at most 1,000 lines and then `and {n} more`: `Skipped:` (`{keyword}  {reason}`), `Renamed:` (`{old} -> {new}`), `Total raised:` (`{keyword}  {rows} logged clicks, YOURLS counted {clicks}`).
- Lines show keywords only, through `printable(keyword, 100)`, never long URLs, titles or addresses.

#### Exit codes and audit

| Code | When |
|---|---|
| 0 | The run finished (skipped links are reported, not an error); dry runs too |
| 1 | The run stopped: preparation, owner, connection, schema, a database or source error, an unexpected error, an interruption |
| 2 | A usage error; nothing was connected |

One audit event `import.completed` per run that got past the arguments and the preparation, through `audit(event, actor, fields)` ([ADR 0031](../adr/0031-logging-health-and-operator-command-output.md)): the actor is the owner, or `OPERATOR` when the owner was not found; the fields are `dryRun` (`true` for a dry run, which is also `completed` when it finishes), `status` (`completed`, `failed` or `interrupted`), `errorCode` (`owner`, `connection`, `schema`, `database`, `source`, `unexpected`, `interrupted`; only when not completed), `linksRead`, `linksImported`, `linksRenamed`, `linksSkipped`, `clicksEvents`, `clicksDaily`, `clicksOrphan` and `durationMs`. No keyword, URL, host or database name. The allow list of M1 already holds these names. The event goes to stderr; the README's commands append stderr to the operator's audit file (see "README").

#### Running the import with Compose (issue 7)

`docker compose run` has no network option, so two small override files ship with each release:

```yaml
# compose.import.yaml: lets the importer reach a database on this host as host.docker.internal
services:
  shortforge:
    extra_hosts:
      - 'host.docker.internal:host-gateway'
```

```yaml
# compose.import-network.yaml: joins the importer to the Docker network of the YOURLS database
services:
  shortforge:
    networks: [default, yourls]
networks:
  yourls:
    external: true
    name: ${YOURLS_NETWORK:?Set YOURLS_NETWORK to the Docker network of the YOURLS database}
```

A run, with the password typed without echo into the shell's environment and stderr kept in the operator's audit file:

```sh
umask 077
read -rs YOURLS_MYSQL_PASSWORD && export YOURLS_MYSQL_PASSWORD
export YOURLS_MYSQL_URL='mysql://yourls_reader@yourls-db/yourls'
YOURLS_NETWORK=yourls_default docker compose -f compose.yaml -f compose.import-network.yaml \
  run --rm -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner admin --dry-run \
  2> >(tee -a operator-audit.log >&2)
unset YOURLS_MYSQL_PASSWORD YOURLS_MYSQL_URL
```

The container inherits the service's memory limit, hardening and `DATABASE_URL`; `.env` values never reach it except through the service's own list ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)). The importer takes no lock against the running server and may run while it serves (see "Running beside the server").

### Contract sweep and YOURLS mapping (issue 3)

**The sweep** (`src/server/api-contract.integration.test.ts`) builds the whole application as `compose.ts` does (accounts with fake passwords, links without title fetch, stats with the fixture countries, redirect, site), on a fresh database with one user, a session, a key, two links with clicks and the setup closed; a second database with no user serves the setup cases.

- **Case table.** `CASES` holds one entry per operation, keyed `"<METHOD> <OpenAPI path>"`, each with one success request, its status and its Zod response schema (from `src/shared`), and one error request with its status. A first test fails unless the keys of `CASES` equal exactly the operations of the generated OpenAPI document, so a route added without its contract case fails the suite.
- **Each case** sends both requests with `inject` and checks them with `expectContract` (status, content type, body against the schema or the Problem schema). It also checks that both statuses are documented in the operation's `responses`.
- **For every operation besides its own cases**: without a credential, every operation that is not public answers 401 with `WWW-Authenticate: Bearer`; a session-only operation called with a key answers 403 (the authentication matrix keeps the full credential grid); a method the path does not have answers 405 with `Allow`; and each documented `4xx` and `5xx` status of the operation is produced at least once in the suite, or is listed with its reason in an `UNREACHABLE` table (for example `503 unavailable`, produced by the M4 tests with a stopped database).
- **Outside the document**: `GET /api/v1/openapi.json` answers 200 JSON that parses as OpenAPI 3.1; `GET /healthz` answers its M1 shape; a CORS preflight on an operation answers 204 only for a listed origin.

| Operation | Success | Error |
|---|---|---|
| `POST /links` | 201 link | 400 `body.url` (`ftp:`) |
| `GET /links` | 200 page with `summary` | 400 `query.sort` unknown |
| `GET /links/{id}` | 200 link | 404 |
| `PATCH /links/{id}` | 200 link | 409 keyword taken |
| `DELETE /links/{id}` | 204 | 404 |
| `GET /links/expand` | 200 link | 400 `query.shortUrl` other host |
| `GET /links/{id}/stats` | 200 `LinkStats` | 404 unknown id |
| `GET /stats` | 200 `OverallStats` | 400 `query.granularity` |
| `GET /public/stats/{keyword}` | 200 `PublicLinkStats` | 404 unknown keyword |
| `POST /session` | 200 session user | 400 missing field |
| `DELETE /session` | 204 | 401 no credential |
| `GET /me` | 200 | 401 |
| `PATCH /me/password` | 204 | 400 short password |
| `GET /me/api-keys` | 200 `{items}` | 401 |
| `POST /me/api-keys` | 201 key with secret | 403 with a key |
| `DELETE /me/api-keys/{id}` | 204 | 404 |
| `GET /users` | 200 page | 401 |
| `POST /users` | 201 | 409 username taken |
| `DELETE /users/{id}` | 204 | 409 deleting oneself |
| `POST /users/{id}/password` | 204 | 404 |
| `GET /setup` | 200 (no user) | 404 (user exists) |
| `POST /setup` | 201 (no user) | 400 wrong token form |
| `GET /site` | 200 | 400 unknown query parameter |
| `PATCH /site` | 200 | 400 empty name |
| `GET /about` | 200 | 403 with a key |

The exact statuses follow the routes as merged; the list of operations is whatever the document holds when issue 3 is built (the table above is the M4 state).

**Absence of YOURLS formats** (`src/server/yourls-absence.integration.test.ts`):
- For every `GET` operation: `?format=json`, `?callback=f`, `?jsonp=f` and `?action=shorturl` answer 400 `validation` (unknown query parameter); `?username=a`, `?password=b` and `?signature=c` answer 400 with "API keys and credentials are accepted only in the Authorization header". For every operation with a body: a body with `format`, `action` or `signature` answers 400.
- `GET /api/v1/version` and `GET /api/v1/yourls-api.php` answer 404 Problem; `GET /yourls-api.php` answers the 404 page (M4).
- `Accept: application/xml` and `Accept: application/javascript` on `GET /links` still answer `application/json`; no answer of the sweep has a content type other than `application/json`, `application/problem+json` or none (204).
- The route set is fixed: after `ready()`, registering a route throws; the operation list equals `CASES`.
- **No address field.** No schema of the OpenAPI document (components, parameters, responses, recursively) has a property whose name matches `/^(ip|ipAddress|ip_address|remoteAddress|clientIp|clientAddress|address)$/i`; every request of the sweep is sent from `203.0.113.9` with `X-Forwarded-For: 198.51.100.7` (the test trusts the injector), and no answer body contains either address.
- **Replacements**: `POST /links` with an existing URL answers 200 with the existing link when duplicates are off; the 61st creation within a minute by one key answers 429 Problem with `Retry-After`; `GET /links?sort=clicks&order=desc&page=1&pageSize=100` answers in order and `pageSize=101` is 400; `sort=rand` is 400; `GET /stats` answers `totalLinks` and `totalClicks` equal to the list's `summary`.

**The mapping document** `docs/yourls-api-mapping.md` holds, in this order: an introduction (all calls use `Authorization: Bearer sf_...` and JSON; keys come from the Account screen); the table below; a link to `/api/v1/openapi.json`. The README links to it from "API" and from "Moving from YOURLS".

| YOURLS call | Shortforge call | Differences |
|---|---|---|
| `yourls-api.php?action=shorturl&url=&keyword=&title=` | `POST /api/v1/links` with JSON `{url, keyword?, title?}` | 201 with the link, or 200 with the existing link when duplicates are off. No IP address in the answer. `source=plugin` has no equivalent. Anonymous calls are impossible |
| `action=expand&shorturl=` | `GET /api/v1/links/expand?shortUrl=` or `?keyword=` | Answers the link object (`url` where YOURLS said `longurl`); 404 Problem when unknown. A full short URL must be on the `PUBLIC_URL` origin |
| `action=url-stats&shorturl=` | `GET /api/v1/links/expand?keyword=` for the `id`, then `GET /api/v1/links/{id}/stats` | Two calls; the link object already holds `clickCount`, `title` and `createdAt`; the statistics add the series and breakdowns. No creator IP |
| `action=stats&filter=top&limit=&start=` | `GET /api/v1/links?sort=clicks&order=desc&pageSize=&page=` | `bottom` is `order=asc`, `last` is `sort=createdAt&order=desc`; `rand` does not exist; `limit` becomes `pageSize` (at most 100, default 25), `start` is an offset: use `page = start / pageSize + 1`, with `start` a multiple of `pageSize`; the totals are the list's `summary` |
| `action=db-stats` | `GET /api/v1/stats` | `totalLinks` and `totalClicks` plus the overall series and breakdowns |
| `action=version` | `GET /healthz` | The `version` field; `db=1` has no equivalent |
| `username` and `password`, `signature`, `timestamp` and `hash` | `Authorization: Bearer sf_...` | Create a key on the Account screen; credentials in the URL are refused |
| `format=xml`, `simple`, `jsonp`, `callback` | none | JSON only |
| plugin actions | none | No plugin system ([ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)) |

`docs-links.test.ts` (created by issue 3 for this check, extended by issue 6) checks that the document has a row for each of `shorturl`, `expand`, `url-stats`, `stats`, `db-stats`, `version`, `signature`, `format` and plugin actions.

### Deployment (issue 5)

**`compose.yaml`** (the parts that change):

```yaml
services:
  shortforge:
    image: ghcr.io/kaandroids/shortforge:${SHORTFORGE_VERSION:?SHORTFORGE_VERSION must be set in .env}
    # no env_file: the application receives only these variables
    environment:
      # DATABASE_URL: the postgres URL of SHORTFORGE_DB_USER, with SHORTFORGE_DB_PASSWORD, at
      # db:5432/POSTGRES_DB; each of the three is required with :? as the variables are today
      DATABASE_URL: …
      PUBLIC_URL: ${PUBLIC_URL:?PUBLIC_URL must be set in .env}
      SITE_TIMEZONE: ${SITE_TIMEZONE:-}
      CLICK_RETENTION_DAYS: ${CLICK_RETENTION_DAYS:-}
      PUBLIC_STATS: ${PUBLIC_STATS:-}
      ALLOW_DUPLICATE_URLS: ${ALLOW_DUPLICATE_URLS:-}
      KEYWORD_LENGTH: ${KEYWORD_LENGTH:-}
      TRUST_PROXY: ${TRUST_PROXY:-}
      CORS_ORIGINS: ${CORS_ORIGINS:-}
      HOME_URL: ${HOME_URL:-}
      LOG_LEVEL: ${LOG_LEVEL:-}
      NODE_OPTIONS: --max-old-space-size=384
    read_only: true
    tmpfs: ['/tmp:size=16m,mode=1777']
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    pids_limit: 128
    # unchanged: init, restart, ports 127.0.0.1:3000:3000, mem_limit 512m, healthcheck, depends_on, logging

  db:
    environment:
      POSTGRES_USER: ${POSTGRES_USER:?…}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?…}
      POSTGRES_DB: ${POSTGRES_DB:?…}
      SHORTFORGE_DB_USER: ${SHORTFORGE_DB_USER:?…}
      SHORTFORGE_DB_PASSWORD: ${SHORTFORGE_DB_PASSWORD:?…}
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./initdb/10-shortforge-role.sh:/docker-entrypoint-initdb.d/10-shortforge-role.sh:ro
    read_only: true
    tmpfs: ['/tmp:size=64m,mode=1777', '/var/run/postgresql:size=1m']
    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_READ_SEARCH, FOWNER, SETGID, SETUID]
    security_opt: ['no-new-privileges:true']
    pids_limit: 256
    # healthcheck: psql as SHORTFORGE_DB_USER, passing only when that role exists and is no superuser
    # unchanged: image by digest, command shared_buffers=128MB, mem_limit 512m, logging
```

**`initdb/10-shortforge-role.sh`**, shipped with each release and bind-mounted read-only. The PostgreSQL entrypoint runs it once, on an empty volume, after creating the superuser and `POSTGRES_DB`; it is written to work whether the entrypoint executes it or sources it (no `set -u`, no change of shell options other than `set -e`, no `exit` on success):

```sh
#!/bin/sh
# The application's own role: owner of POSTGRES_DB, no superuser, no other database.
set -e
case "$SHORTFORGE_DB_USER" in
  ''|"$POSTGRES_USER") echo 'SHORTFORGE_DB_USER must be set and differ from POSTGRES_USER' >&2; false ;;
esac
case "$SHORTFORGE_DB_PASSWORD" in
  ''|*[!0-9a-f]*) weak=yes ;;
  *) if [ "${#SHORTFORGE_DB_PASSWORD}" -lt 32 ]; then weak=yes; else weak=no; fi ;;
esac
if [ "$weak" = yes ]; then
  echo 'SHORTFORGE_DB_PASSWORD must be at least 32 hexadecimal characters (openssl rand -hex 32)' >&2; false
fi
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_user SHORTFORGE_DB_USER
\getenv app_password SHORTFORGE_DB_PASSWORD
\getenv db POSTGRES_DB
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER DATABASE :"db" OWNER TO :"app_user";
REVOKE CONNECT, TEMPORARY ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"db" TO :"app_user";
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL
```

The password reaches psql through the environment (`\getenv`), never through its arguments. A failing check makes the entrypoint stop, so the container never starts with a wrong role; the volume then holds a half-initialised cluster and is removed with `docker compose down -v` before the next try (the README says so). On PostgreSQL 17 the `public` schema belongs to the database owner, so the role creates the tables and the `drizzle` schema of the migration runner ([ADR 0025](../adr/0025-migration-runner.md)); it cannot reach other databases or the server's files ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)). PostgreSQL keeps its root entrypoint with the five capabilities it needs to prepare its directories and switch to its own user; running the container as `postgres` from the start would need the volume's ownership prepared on the host, which the shipped files cannot do.

**`compose.caddy.yaml`**:

```yaml
services:
  caddy:
    networks:
      proxy:
        ipv4_address: 10.213.0.2
        ipv6_address: fd5f:213::2
    mem_limit: 128m
    read_only: true
    tmpfs: ['/tmp:size=16m,mode=1777']
    cap_drop: [ALL]
    cap_add: [NET_BIND_SERVICE]
    security_opt: ['no-new-privileges:true']
    pids_limit: 128
  shortforge:
    environment:
      TRUST_PROXY: 10.213.0.2,fd5f:213::2
networks:
  proxy:
    enable_ipv6: true
    ipam:
      config:
        - subnet: 10.213.0.0/29
          ip_range: 10.213.0.4/30
          gateway: 10.213.0.1
        - subnet: fd5f:213::/64
          ip_range: fd5f:213::1:0/112
          gateway: fd5f:213::1
```

**Amendments found while building.**
- **`ip_range` on the Caddy network.** Docker hands out addresses from the lowest free one, and `shortforge` starts before Caddy, so it took `10.213.0.2` and Caddy failed with "Address already in use". The `ip_range` entries keep automatic addresses away from Caddy's two fixed ones; the `gateway` entries make the gateway addresses explicit.
- **The database healthcheck.** With `restart: unless-stopped`, a refusal by the init script restarts the container on the half-initialised volume, where PostgreSQL starts without the role and `pg_isready` passes, so "never becomes healthy" would be false (with equal names the superuser alone also passes). The healthcheck connects as `SHORTFORGE_DB_USER` and requires `not rolsuper`; the application waits for it (`depends_on`).
- **`DAC_READ_SEARCH` instead of `DAC_OVERRIDE`** for the database: the entrypoint only has to read and traverse directories it does not own; it creates and changes what it needs through `CHOWN` and `FOWNER`. The refusal cases and the browser tests pass with it.
- **The password check has no `grep`**: a `case` on the characters and a length test. `template1` also loses `CONNECT` for `PUBLIC`.
- **Base image and `busybox`.** Both `node:22-alpine` pins moved to `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400`. Grype still reports CVE-2026-38753 (high, fixed in busybox 1.38.0-r10) for `busybox`, `busybox-binsh` and `ssl_client`, but the Alpine 3.25 repository has only r9, so `apk upgrade` cannot fix it. `.grype.yaml` holds an exception for each of the three packages, scoped to the package and type, with a reason and a review date of 2027-01-15; remove it when the base contains r10. *Amended:* Alpine 3.25 now has busybox 1.38.0-r13, which also fixes CVE-2026-124747 and CVE-2026-38755; the runtime stage runs `apk upgrade --no-cache busybox busybox-binsh ssl_client` before it removes the package managers, and `.grype.yaml` is empty again.

Caddy's data and configuration stay on their volumes; port `443/udp` stays published.

**`.env.example`** changes: `POSTGRES_USER=postgres` (the maintenance superuser); `SHORTFORGE_DB_USER=shortforge` and an empty `SHORTFORGE_DB_PASSWORD` ("`openssl rand -hex 32`; must differ in name from `POSTGRES_USER`"); `SHORTFORGE_VERSION` set to the current release (`1.0.0` from the release pull request), with "add `@sha256:…` from the release notes to pin the exact image"; the host `DATABASE_URL` for development now uses the `postgres` superuser, because the integration tests create and drop databases; a development section (issue 2) with empty `MARIADB_ROOT_PASSWORD` and `MYSQL_ROOT_PASSWORD` and the two test URL variables `YOURLS_TEST_MYSQL_URL` and `YOURLS_TEST_MYSQL8_URL`, which point at port 3306 on 127.0.0.1 and port 3307 on 127.0.0.1 as `root` and whose password the developer fills in. The file's first comment says to create `.env` with `umask 077` and to keep it at `chmod 600`.

**Dockerfile**, runtime stage, before `USER node`:

```dockerfile
# The runtime needs only node: npm, npx, yarn and corepack and their dependencies are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
```

**CI** (`ci.yml`):
- **Database variables per job.** The workflow-level `POSTGRES_*` variables move into the jobs. `test` keeps its own (the service's superuser, which the integration tests need to create databases) plus `MARIADB_ROOT_PASSWORD` and `MYSQL_ROOT_PASSWORD`, throwaway values for the service containers. `e2e` gets `POSTGRES_USER=postgres`, `POSTGRES_PASSWORD`, `POSTGRES_DB=shortforge`, `SHORTFORGE_DB_USER=shortforge` and a hexadecimal `SHORTFORGE_DB_PASSWORD`, all throwaway values. `build` gets none, so each Compose case sees only what it sets.
- `test`: the PostgreSQL service image is `postgres:17-alpine@sha256:<the digest of compose.yaml>`; the MariaDB 10.11 and MySQL 8.4 services of issue 2 are pinned by digest.
- `build`, after the image build:
  - "no package manager in the image": `docker run --rm --entrypoint sh shortforge:ci -c '! command -v npm && ! command -v npx && ! command -v yarn && ! command -v corepack'`;
  - "scan the image": Anchore's `scan-action`, pinned by commit, with `grype-version` set, on `shortforge:ci`, `fail-build: true`, `severity-cutoff: high`, `only-fixed: true`, configuration `.grype.yaml`, results in the job summary;
  - the Compose cases gain `no-app-user` (`SHORTFORGE_DB_USER must be set`), `no-app-password` (`SHORTFORGE_DB_PASSWORD must be set`) and `no-version` (`SHORTFORGE_VERSION must be set`), and the cases now run in an empty environment for every database variable;
  - "check the Compose overlays": `docker compose config --quiet` for `compose.yaml` alone and with each of `compose.caddy.yaml`, `compose.dev.yaml`, `compose.import.yaml`, `compose.import-network.yaml` (with `YOURLS_NETWORK` set) and `compose.release-check.yaml`; `compose.import-network.yaml` without `YOURLS_NETWORK` fails with its message;
  - "the init script refuses": a `postgres` container with the script mounted and `SHORTFORGE_DB_USER` equal to `POSTGRES_USER` never becomes healthy and logs the refusal; the same with a password `secret`.
- `e2e`: the `.env` is built from the job's variables plus `SHORTFORGE_VERSION=dev` (the `compose.dev.yaml` image). After the browser tests, still on the same stack:
  - roles: `docker compose exec -T db psql -U postgres -tAc "SELECT rolsuper FROM pg_roles WHERE rolname = 'shortforge'"` is `f`; the owner of `links` is `shortforge`; `docker compose exec -T shortforge env` holds no `POSTGRES_` name;
  - **through Caddy**: the stack is brought up again with `compose.caddy.yaml` added (`SHORTFORGE_DOMAIN=http://localhost`, so Caddy serves plain HTTP); `curl http://127.0.0.1/healthz` and `curl -g 'http://[::1]/healthz'` both answer 200 with `viaTrustedProxy: true`, and a `GET` of a short link through Caddy answers 302. This runs the hardened containers, the read-only Caddy and the IPv6 network together.
- `.grype.yaml`: `fail-on-severity: high`, `only-fixed: true`, an empty `ignore` list. An exception added later carries a `# reason, review by YYYY-MM-DD` comment, which `deployment.test.ts` requires.

### Release check (issue 8)

```
pnpm release:check --version 1.0.0 --image <local image id> [--out release-check]
```

`scripts/release-check.ts` uses the shipped files: `docker compose -p sf-release -f compose.yaml -f compose.caddy.yaml -f compose.release-check.yaml`, with its variables (`PUBLIC_URL=http://localhost`, `SHORTFORGE_DOMAIN=http://localhost`, random hexadecimal passwords, `SHORTFORGE_VERSION` the version under test, the image tagged locally under that name). *Amended in issue 8:* the check writes no `.env`, not even a temporary one: the variables, passwords included, are only in the environment of the `docker` child processes it starts, and Compose is given `--env-file /dev/null` so that no `.env` in the working copy is read either. `compose.release-check.yaml` sets `cpus: 1.0` on `shortforge`, `db` and `caddy`, and adds a `yourls-db` service (MariaDB 10.11, pinned) on the default network, which only the check uses. Every step has a time limit, and the whole check stops after 30 minutes. A `finally` block always runs `docker rm -f sf-release-import` and `docker compose down -v --remove-orphans`, also after a failure or an interrupt; the check runs the same removal first, before it starts anything, so a stack left by a run that was cut short does not break the next one. The removal runs in its own process group (a Ctrl-C in the terminal does not reach it), and every `SIGINT` or `SIGTERM` that arrives while it runs is ignored. The first signal aborts the check, which then removes its stack; only a second `SIGINT` before the removal has begun exits at once (130), leaving the stack to the next run's first removal. Phases, in order:

1. **Start** with `up -d --wait`. Read the setup token from the logs, `POST /api/v1/setup`, sign in, create a key (with `Origin: http://localhost`). The token, passwords and key stay in memory.
2. **Version**: `GET /healthz` answers `version` equal to `--version`, and `docker inspect` shows the running `shortforge` container uses `--image`; else fail.
3. **Import**: load a YOURLS database made by `generateYourlsData(1, { links: 5000, clicks: 200000, days: 400 })` into `yourls-db` (with a `SELECT`-only user), run `docker compose run --name sf-release-import -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner admin` (no `--rm`, so its exit code and `OOMKilled` can be read before the container is removed), sample its memory every second, and compare every number of the report with the generator's expected counts. A difference fails the check ("a test import reports correctly").
4. **Latency**: after 10 seconds of warm-up that are not measured, `measureLatency({ baseUrl: 'http://localhost', keywords: <1,000 imported keywords>, ratePerSecond: 50, durationSeconds: 60, maxInFlight: 20 })` through Caddy; then the request lines of that window from `docker compose logs --since` (302 lines with `route: null`) give the server-side p95. `measureLatency` gains the `keywords` option (round robin; `keyword` stays for the M4 spec, exactly one of the two is required). Through Caddy all requests come from one address; with 1,000 keywords each link gets 3 a minute, below the cap of 10, so the clicks are recorded as in real use.
5. **Load**: five minutes of 100 redirects a second over the 1,000 keywords, one public statistics call a second, two `GET /api/v1/links` calls a second with the key, while `docker stats` is sampled every second for every container and `memory.peak` is read from each container's cgroup at the end.
6. **Verdict** (`evaluateReleaseCheck`, pure): fail when the server-side or the client-side p95 is 50 ms or more; when the server's request lines in the latency window are fewer than 95 % of the redirects the client counted (the window missed lines, for example through a clock that drifted, and the server p95 would stand on part of the sample); when any request of the latency phase failed; when more than 1 % of the load phase's requests failed (an answer other than the expected 302 or 200, or no answer), or it sent none; when any container has `OOMKilled` true or a restart count above 0; when the import's exit code is not 0 or its report differs; when the sum of the peaks of `shortforge`, `db`, `caddy` and the import container exceeds 1,536 MB. The check exits 0 or 1.
7. **Results**: `release-check/result.json` (every measurement, the thresholds, the image ID, the Docker and kernel versions, the runner's CPU count and memory, the date and the commit) and `release-check/result.md` (a short table for the release notes). Neither holds a password, token, key, `.env` value or log line; `evaluate.test.ts` checks the result writer against a sample with planted secrets.

*Amended in issue 8 (from the release check):* the first run of the check on the candidate failed with `503` answers to 4 of 3,000 latency-phase and 79 of 30,000 load-phase redirects, because a lookup beyond the 4 running ones was refused at once. Lookups beyond the cap now wait in a bounded list of 64 within their 3-second limit (M4 design, "Amendments after M4"; [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md)); the thresholds of the verdict are unchanged.

**Release workflow** (`release.yml`, triggered by `v*` tags; two jobs, [ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)):

- **`verify`** (`permissions: contents: read`; checkout with `persist-credentials: false`):
  1. The tag is on `main` (the checkout has `fetch-depth: 0`, so `origin/main` is there without another fetch); the tag equals `package.json`'s version; `.env.example`'s `SHORTFORGE_VERSION` equals it.
  2. Build the image once with Buildx (`load: true`), tagged `ghcr.io/kaandroids/shortforge:<version>`; record its image ID as the job output `image-id`.
  3. `pnpm release:check --version <version> --image <id>`.
  4. Scan the image (as in CI); make an SPDX JSON SBOM with Anchore's `sbom-action` (pinned by commit, `syft-version` set).
  5. `docker save` the image to `image.tar`; gather the release files under their asset names: the release check results, `sbom.spdx.json` and the deployment files (`compose.yaml`, `compose.caddy.yaml`, `compose.import.yaml`, `compose.import-network.yaml`, `Caddyfile`, `.env.example`, `initdb/10-shortforge-role.sh`); compute `SHA256SUMS` over them and give the SHA-256 of `SHA256SUMS` itself as the job output `sums-sha256`; upload `image.tar` and the release files as artifacts.
- **`publish`** (`needs: verify`; `environment: release`; `permissions: contents: write, packages: write, id-token: write, attestations: write`; no checkout and no package installation):
  1. Download the artifacts; refuse unless `SHA256SUMS` has the SHA-256 of verify's output `sums-sha256` and every file matches `SHA256SUMS`; `docker load -i image.tar`; refuse unless the loaded image's ID equals verify's output `image-id` (passed through `env`, not read from a file of the artifact).
  2. Log in to GHCR with the workflow's token; push `<version>`; read the pushed digest.
  3. Attach a build provenance attestation to that digest (`actions/attest-build-provenance`, pinned by commit, `push-to-registry: true`); only then, for a version without `-`, push `latest`.
  4. `gh release create v<version> --repo "$GITHUB_REPOSITORY" --draft --verify-tag` with notes generated by GitHub plus the image reference with its digest (`ghcr.io/kaandroids/shortforge:<version>@sha256:…`) and the `result.md` table. *Amended in issue 8:* the release is created as a draft, because immutable releases allow no asset to be added once published; the maintainer attaches `reference-vm.md` and `yourls-rehearsal.md` with their own `MAINTAINER-SHA256SUMS` and publishes the draft; `SHA256SUMS` is not made again (amended, issue 130; `docs/architecture/infrastructure.md`, "Releases").

**Release assets**: `compose.yaml`, `compose.caddy.yaml`, `compose.import.yaml`, `compose.import-network.yaml`, `Caddyfile`, `.env.example`, `initdb/10-shortforge-role.sh` (the deployment files the README's quick start downloads), `sbom.spdx.json`, `release-check.json` and `release-check.md`, and, attached by the maintainer, `reference-vm.md` (the run on the reference machine), `yourls-rehearsal.md` (the stock YOURLS rehearsal) and `MAINTAINER-SHA256SUMS` (their checksums). The image tar is never a release asset.

`SHA256SUMS` is a release asset too: the SHA-256 of every asset the workflow uploads, one `sha256sum` line each by its asset name, which the quick start checks with `sha256sum -c --ignore-missing`. The workflow's `SHA256SUMS` covers the assets the workflow uploads and stays exactly as `verify` computed it. *Amended after the release candidate (issue 130):* the maintainer no longer makes it again; the files attached by hand, `reference-vm.md` and `yourls-rehearsal.md`, get their own `MAINTAINER-SHA256SUMS` (`sha256sum reference-vm.md yourls-rehearsal.md > MAINTAINER-SHA256SUMS`, uploaded with them, no `--clobber`; the commands are in `docs/architecture/infrastructure.md`, "Releases"), so the checksums users verify are the ones the workflow produced; the workflow attaches a build provenance attestation to `SHA256SUMS` (`gh attestation verify SHA256SUMS --repo kaandroids/shortforge`), so a replaced copy is detectable, while no attestation covers `MAINTAINER-SHA256SUMS` or the two files; and the quick start checks `SHA256SUMS` only; `.env.example` is uploaded as `env.example` and `initdb/10-shortforge-role.sh` as `10-shortforge-role.sh`, because asset names have no folders and GitHub renames names starting with a dot.

`release-check.yml` (`workflow_dispatch` on any branch; `permissions: contents: read`; checkout with `persist-credentials: false`) runs `verify`'s steps 2 to 4 only, so a candidate can be measured before tagging; its artifacts are the results and the SBOM.

**Repository settings** (recorded in `docs/architecture/infrastructure.md` by issue 8; set by the maintainer): a tag ruleset on `refs/tags/v*` that lets only the maintainer create tags and blocks updates and deletions; immutable releases turned on; the environment `release` limited to `v*` tags. `deployment.test.ts` checks that every `uses:` of every workflow is pinned to a 40-character commit.

### README (issues 1, 3, 5, 6 and 7)

The README becomes the operator's guide. Its sections, in order, and the issue that writes each:

| Section | Content | Issue |
|---|---|---|
| Shortforge | What it is, the YOURLS credit (existing); status: the current release | 6 |
| Requirements | One list: a Linux machine with 2 GB of memory, Docker Engine 27 or later with IPv6 in the kernel, Docker Compose 2.24 or later, a domain for TLS. Nothing else: no PHP, no extensions, no database server | 6 |
| Quick start | Download the release's deployment files (including `initdb/10-shortforge-role.sh`, in a folder of that name); `umask 077` before copying `.env.example` to `.env`, `chmod 600 .env`; fill in `.env` (`openssl rand -hex 32` for each password); `docker compose -f compose.yaml -f compose.caddy.yaml up -d`; checked word for word on a clean machine in the release run | 6 (5 for the variables) |
| First-run setup | The setup token (existing) | 6 |
| Configuration | The table of the eleven variables (name, default, meaning) between `<!-- configuration:start -->` and `<!-- configuration:end -->`, then the table of the Compose-only variables (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `SHORTFORGE_DB_USER`, `SHORTFORGE_DB_PASSWORD`, `SHORTFORGE_VERSION`, `SHORTFORGE_DOMAIN`, `YOURLS_NETWORK`) and the importer's two | 6 |
| Running behind a proxy | Existing text, plus: the Caddy override trusts Caddy's IPv4 and IPv6 address; Caddy installed on the host instead (trust the Docker gateway address the application sees, shown by `/healthz`, and nothing wider); a CDN in front of Caddy (list the CDN's ranges in Caddy's `trusted_proxies`, or every visitor gets the CDN's address and its country; CDN country headers are never used); after any change, check `/healthz` | 6 (5 for IPv6) |
| Security of the deployment | The two database roles and why their names must differ; a failed first start of the database (`docker compose down -v` before the next try); the hardened containers and what to do if a host lacks IPv6; only listed variables reach the application; images pinned by version or digest; releases are scanned and carry an SBOM and a provenance attestation (`gh attestation verify oci://ghcr.io/kaandroids/shortforge:<version> --repo kaandroids/shortforge`) | 5 |
| Operator commands | `migrate`, `user:reset-password` (with and without `--password-stdin`), `import-yourls` (link to "Moving from YOURLS"); exit codes; commands print their log lines and audit events on stderr, so the examples end with `2> >(tee -a operator-audit.log >&2)` to keep them (file created with `umask 077`); `docker compose run --rm` removes the container and its own log | 1 |
| Upgrade and rollback | Read the release notes; back up; set `SHORTFORGE_VERSION` (optionally with the digest); `docker compose pull && docker compose up -d`; roll back by restoring the backup and the previous version | 6 |
| Backup and restore | `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump` (with `umask 077`); restore: `docker compose stop shortforge`, `docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --single-transaction' < shortforge.dump`, `docker compose start shortforge`; tried once in the issue's pull request; backups hold personal data (see Privacy) | 6 |
| Using Shortforge, API, Short links and statistics, What a click stores, Abuse, Updating the country database | Existing (M3, M4); "API" links `docs/yourls-api-mapping.md` | 3 for the link |
| Rate limits | One table: API 600 a minute per key or session; calls without credentials 120 a minute per address; link creation 60 a minute per user; sign-in limits; setup 10 per 15 minutes; recorded clicks 10 a minute per address and link; all in memory, reset by a restart | 6 |
| Privacy and GDPR | See below | 6 |
| Moving from YOURLS | See below | 7 (6 writes the heading and a one-line placeholder) |
| Development, Documentation, Licence | Existing; development adds the `importer` profile with MariaDB and MySQL on `127.0.0.1` (issue 2) | 6 |

**Privacy and GDPR** states:
- what is stored and for how long: click events (time, country, referrer host, browser and system family, device type) for `CLICK_RETENTION_DAYS` days, then deleted within a day; daily counts for as long as the link exists; users (username, password hash, last sign-in), sessions until they expire, API keys until revoked; the long URLs and titles users enter; container logs, with usernames in audit events, until Docker's size rotation drops them (3 files of 10 MB per service, which on a quiet site can mean months); the operator's own `operator-audit.log`, kept as long as the operator keeps it;
- that no address is stored; the visitor's address is looked up in the bundled DB-IP file in memory and dropped; operators name this country lookup in their own privacy notice, with a sample sentence;
- that a referrer host is coarse but can still identify: a host such as `intranet.small-company.example` or a personal site tells who clicked, so click events are treated as personal data for their retention period;
- erasing a user: delete the user on the Users screen (sessions and keys go with it, links stay without an owner); log lines rotate out by themselves, or recreate the container (`docker compose up -d --force-recreate shortforge`) to drop its logs at once; remove the user's lines from `operator-audit.log`; failed sign-ins carry no username;
- backups: they hold the same data and follow the operator's own retention, so an erased user and expired click events remain in older backups until those expire; keep backups no longer than `CLICK_RETENTION_DAYS`, or delete older ones;
- after an import from YOURLS: the old database still holds addresses, full user agents and referrers; delete it, and its backups, once the switch is done.

**Moving from YOURLS** (issue 7), steps:
1. *Before*: YOURLS 1.8 or later (1.9 and 1.10 are supported, on MySQL or MariaDB); run Shortforge once and create the owner user; back up both databases. The Shortforge backup taken now is the way to undo an import: restore it to return to the state before.
2. *Reaching the YOURLS database*: a database in Docker on the same machine (`compose.import-network.yaml` with `YOURLS_NETWORK`, found with `docker network ls`); a database on this host (`compose.import.yaml`, host `host.docker.internal`); a remote database through an SSH tunnel bound to the Docker bridge address (`ssh -L 172.17.0.1:3307:127.0.0.1:3306 yourls-host`, with `compose.import.yaml` and port 3307); a remote database without a tunnel only with `?ssl=verify` (and `ssl-ca` for a private authority). A MySQL listening on, or a tunnel bound to, the Docker bridge is reachable from every container on the host: bind it only for the import and close it afterwards, and keep the host's firewall closed for that port. Create a reader with `SELECT` on `yourls_url` and `yourls_log` only (`CREATE USER` and two `GRANT SELECT` statements; the password typed by the operator).
   *Encryption* (step 2 says it too): without `ssl` in the URL the connection is not encrypted, which is safe only on the same machine, on a Docker network or through an SSH tunnel; a remote database needs `ssl=verify` (the importer refuses a remote host without it before connecting, ADR 0032); `ssl=required` encrypts but does not check the certificate and is accepted for local and private hosts only.
3. *Passing the connection*: `read -rs YOURLS_MYSQL_PASSWORD`, `export` it and `YOURLS_MYSQL_URL` (without a password: the importer refuses one in the URL), pass both with `-e NAME` so no value is on the command line or in the shell history, and `unset` both after the run.
4. *Dry run, then the real run*: the dry run writes nothing (each batch is rolled back) but takes as long as a real run; reading the report and its lists; `--on-conflict rename` and its `old -> new` lines (the random keywords of a dry run are not the ones the real run draws); `url_duplicate` and `ALLOW_DUPLICATE_URLS` (turn it on before importing to keep every keyword of a repeated URL; it can be turned off afterwards); links that differ only by `#fragment` are distinct; `url_scheme` links (`ftp:`, `mailto:`) are not imported on purpose; `short_url_loop` (a long URL on the Shortforge domain); an interrupted run is resumed by running the same command; the `import.completed` line in `operator-audit.log`.
5. *API calls*: link to `docs/yourls-api-mapping.md`.
6. *Bundled YOURLS plugins*: "Allow Hyphens in Short URLs" (hyphens and underscores are always allowed); "Random ShortURLs" (a link without a keyword always gets a random one of `KEYWORD_LENGTH`, default 6); "Sample Admin Page", "Sample Plugin", "YOURLS Toolbar" and "Random Backgrounds" have no equivalent and their options are not imported; third-party plugins do not work ([ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)).
7. *After*: point the short domain to Shortforge; imported keywords keep their values, so their short URLs work; renamed keywords break their old short URLs (listed in the report); `/abc+` still shows statistics; redirects are 302, not 301; clicks older than `CLICK_RETENTION_DAYS` are daily counts only; what is not imported (users, passwords, signatures, options, plugin data, link creator addresses, visitor addresses, full user agents and referrers, skipped links and their clicks, orphan clicks); delete the YOURLS database and its backups (see Privacy).

### Logs and strings

| Line | Level | Fields | Written by |
|---|---|---|---|
| `process.crashed` | `fatal` | `err` | crash handlers (issue 1) |
| `import.completed` | `info` (audit) | the counts above | importer (issues 4, 7), on stderr |
| `user.password_reset` | `info` (audit) | as M2 | `resetPassword` (unchanged), on stderr in the command |
| `migrations.applied` | `info` | as M1 | step 2 (unchanged) |

Command output that is not a log line (the report, progress, messages, prompts) comes from the catalogue too: new namespaces `cli.*`, `commands.*` and `importer.*`, with the texts quoted in this document. No new text reaches the admin app.

### Screens

None. No screen is added or changed in M5.

## Data

**PostgreSQL schema.** No migration in M5: the importer owns no table, and the commands, the contract sweep and the release work change no schema. The journal ends at `0004_click_stats`.

**Database roles** (issue 5). Not a migration but the volume's first initialisation: the PostgreSQL image runs `/docker-entrypoint-initdb.d/10-shortforge-role.sh` once, when the volume is empty, after creating `POSTGRES_USER` and `POSTGRES_DB`. The order on a new installation is: the superuser and the database (the image), the checks, the application role, the ownership and the connection rights (the script), then the first start of `shortforge`, whose migrations create every table owned by the application role. No release exists, so no installation is moved; development and CI volumes made before issue 5 are recreated with `docker compose down -v`.

**Read from YOURLS** (issues 2, 4 and 7; tables `<prefix>url` and `<prefix>log` of YOURLS 1.8 to 1.10, installed or upgraded):

| YOURLS column | Type in YOURLS | Shortforge | Mapping |
|---|---|---|---|
| `url.keyword` | `varchar(100)`, `utf8mb4_bin`, primary key (a `_bin` collation is required) | `links.keyword` | Read cut to 101 characters; as is; refused keywords skipped or renamed in the rename pass |
| `url.url` | `text`, `utf8mb4_bin` | `links.url` | Trimmed; over 2,048 characters `url_too_long`; else the link rules decide |
| `url.title` | `text`, may be `NULL` | `links.title` | First 1,000 characters, cleaned by links; empty means none |
| `url.timestamp` | `timestamp` | `links.created_at` | Text in the server's default zone, read as UTC; zero gives 1970-01-01 |
| `url.clicks` | `int unsigned` | `links.click_count` | `max(clicks, logged clicks)` |
| `url.ip` | `varchar(41)` | nothing | Not read |
| `log.click_id` | `int`, primary key | nothing | Page order only |
| `log.click_time` | `datetime` | `click_events.occurred_at` or a `click_daily` day | UTC; before the cut-off, a day in `SITE_TIMEZONE`; zero or pre-1970: not a click |
| `log.shorturl` | `varchar(100) BINARY` (`utf8mb4_bin`) when installed by 1.8 to 1.10; `varchar(200)` in an older character set and collation when upgraded | which link | Exact match with `url.keyword`: index, same length, and the column character set's `_bin` collation; none: orphan |
| `log.referrer` | `varchar(200)` | `referrer_host` | `direct` or empty: none; else the host by `deriveClickFields` |
| `log.user_agent` | `varchar(255)` | `browser`, `os`, `device` | Read cut to 512; in memory only |
| `log.ip_address` | `varchar(41)` | `country` when the log has none | Read cut to 45; in memory only |
| `log.country_code` | `char(2)` | `country` | `^[A-Za-z]{2}$`, then upper-cased, not `EU`, `AP`, `XX`, `ZZ`: kept; else derived; else none |
| `options.*` | — | nothing | The table is not read |

**Resulting consistency.** `links.click_count` equals the YOURLS counter, or the number of logged clicks when that is higher ("total raised"). The sum of `click_daily.count` of a link is at most its `click_count`; the difference is the "clicks only in link totals", which have no day. Writes go only through `createLink`, `recordClick` and `recordHistoricalDays`; there is no direct SQL on `links`, `click_events` or `click_daily`.

**Personal data.** The importer stores none: the address, user agent and referrer of each click are in memory for one page; the creator address of each link is not read. The dry-run ledger holds keywords and URL hashes only.

## Error handling and edge cases

| Cause | Result |
|---|---|
| Missing or invalid argument, a password in the URL, `ssl=required` for a remote host, unknown flag | exit 2, one message naming the argument; nothing connected |
| Configuration invalid, PostgreSQL unreachable, migration failure (any command) | M1's message, exit 1 |
| Unknown owner | `No Shortforge user is named …`, exit 1, audit `failed` with `owner` |
| `ssl` absent and the host resolves to any address that is not loopback or private (ADR 0032) | `The host resolves to a public address and no ssl is set, so the connection would not be encrypted: use ssl=verify.`, exit 1, audit `connection` |
| Fallback: a remote host without `ssl` whose server needs its key for `caching_sha2_password` (normally refused earlier by `PLAINTEXT_PUBLIC`) | `The server asks for the password over an unencrypted connection to a remote host: use ssl=verify.`, exit 1, audit `connection` |
| Connection refused, wrong password, unknown database, a host name that does not resolve, TLS or certificate failure, a clear-text password request, 10-second timeout | `Could not connect to the YOURLS database ({code}).`, exit 1, audit `connection` |
| `ssl=required` for a host that resolves to any address that is not loopback or private | `ssl=required does not check the server's certificate: use ssl=verify for a host that resolves to a public address.`, exit 1, audit `connection` |
| Table or column missing (wrong prefix; YOURLS before 1.5 has no `title`), keyword column not case-sensitive or wider than 100 characters, `log.shorturl` in an unsupported character set | names the table or column, no report, exit 1, audit `schema` |
| User without `SELECT` on a table | the table is reported missing (`information_schema` hides it), exit 1 |
| A link refused by the rules | skipped with its code, exit 0 |
| PostgreSQL error or source error mid-run, a source statement over 60 seconds included | open batch rolled back, report so far, exit 1, audit `database` (a PostgreSQL error with its SQLSTATE, or an unreachable database) or `source`; any other error, a Node code such as `EPIPE` included, is `unexpected`; a re-run continues |
| `SIGINT` or `SIGTERM` | open batch rolled back, report so far, exit 1, audit `interrupted`; a second signal exits 130 at once |
| `reset-password` without a terminal and without `--password-stdin` | exit 2 |
| Uncaught error in any command | `process.crashed` through the serializer, exit 1 |
| Init script check fails (equal role names, weak password) | the database container stops with the message; `docker compose down -v` before the next try |
| Image scan finds a high or critical vulnerability with a fix | CI `build` fails; fix by updating, or record an exception with reason and date |
| Release check over 50 ms p95, a failed request in the latency phase, more than 1 % failed in the load phase, server lines under 95 % of the redirects, out of memory, restart, peak sum over 1,536 MB, wrong import report | `verify` fails and `publish` never runs |
| Loaded image ID differs from the verified one | `publish` stops before pushing |

**Edge cases.**
- **Case.** `abc` and `ABC` are two links, each with its own clicks; a log row `Abc` with no such link is an orphan, also in an upgraded case-insensitive log table.
- **Trailing spaces.** The source collations ignore them; the length term of the queries keeps `abc ` out of `abc`'s clicks. A YOURLS keyword with a space is `keyword_invalid` here.
- **Long values.** Keywords up to 100 characters on both sides (101 read, refused); URLs, titles, user agents and addresses are cut in SQL before they reach the process.
- **Zero dates.** A link with timestamp `0000-00-00 00:00:00` gets `1970-01-01T00:00:00Z`, the same on every run, so a renamed link is still recognised. A click with a zero time is no click: it is not an event or a day, it is not in `rows`, and when the counter is at least the number of log rows the total still includes it through `base`.
- **Server time zone.** Link times are read with the YOURLS server's default zone, as YOURLS wrote them. If that zone was changed after the links were made, their times shift by the difference; click times (`DATETIME`) never shift. A daylight-saving gap of the server zone can have moved a link time by one hour when YOURLS wrote it; that cannot be undone.
- **Clicks in the future** (a wrong YOURLS clock) are events with their stored time.
- **Same URL, several keywords.** With duplicates off, the first keyword in binary order is imported and the others are `url_duplicate`; with `ALLOW_DUPLICATE_URLS=true` all are imported.
- **A long URL on the Shortforge domain** (for example a YOURLS link to another short URL of the same domain) is `short_url_loop`.
- **Renames never steal keywords.** They run after every link has had its own keyword, so a random keyword cannot take one a later YOURLS link needs.
- **Rename and the owner.** A re-run recognises a renamed link by owner, URL and creation time, before `createLink`. If the owner user was deleted between runs (its links lose their owner), or two YOURLS links with the same URL and the same second both needed renaming with duplicates allowed, a re-run can create a second copy or skip the second link.
- **A re-run with another owner** skips every link already imported under its own keyword and attributes only new ones to the new owner; renamed links of the first owner are not recognised and may be imported again under the new owner.
- **Running beside the server.** A real batch holds the advisory lock of each URL it creates until it commits (at most `--batch-size`, by default 100). A user creating the same URL in that moment waits, and after 5 seconds gets the 503 of the statement timeout. A dry run holds the same locks only until its batch is rolled back, never across batches, so it cannot exhaust PostgreSQL's lock table (`max_locks_per_transaction` × connections) on a large source. Imports run before the domain is switched, so a collision is rare; the README says to import before announcing the switch.
- **A link with hundreds of thousands of clicks** makes its batch take minutes (three statements per event); the progress line appears after the batch. Events older than the retention period cost one row per day instead.
- **Retention after the import.** Imported events older than the retention period never exist; those inside it are deleted by the daily task like live ones.
- **Dry run.** It writes nothing, takes about as long as a real run, consumes link ids (rolled-back rows still use their sequence values, so the ids of the real run that follows start higher; ids are never shown) and draws other random keywords than the real run. Its audit event has `dryRun: true`.
- **YOURLS sample links** (`ozh`, `yourlsorg`, `ozhblog` of a stock installation) are imported like any other link.
- **Terminal output.** Keywords, usernames, argument names and error codes in messages go through `printable` or `safeCode`.
- **Hardening.** If a host kernel has no IPv6, creating the `proxy` network fails with a clear Docker error; the README says which lines to remove.

## Testing approach

The levels are those of M1 to M4: unit (Vitest, no database), integration (Vitest on a real PostgreSQL, `*.integration.test.ts`, a fresh database per file; for the importer also a fresh source database per file, on MariaDB 10.11 and on MySQL 8.4), contract (`expectContract`), and end to end (Playwright on the image). M5 adds no screen, so it adds no browser flow; every existing flow runs on the hardened stack of issue 5. No test reaches the internet: YOURLS links point at `.test` and `.invalid` hosts, the importer tests run under the outbound-connection guard, and the fixture country file of M4 is used.

**Test seams.**
- `runImportCommand(argv, io, prepare)`: tests pass a captured `io` (`stdout`, `stderr` as string buffers, `env`, an `AbortController`'s signal) and a `prepare` that answers `ImportDeps` for the test database, with `now` fixed, `afterBatch` where locks are sampled and, where a failure is forced, a `stats` wrapper that throws on the n-th `recordClick` or an `openSource` that fails.
- **Two source engines** (decision 20). `yourlsEngines()` answers the engines whose URL variable is set: `mariadb` from `YOURLS_TEST_MYSQL_URL`, `mysql` from `YOURLS_TEST_MYSQL8_URL`. Every importer integration file runs its suite once per engine with `describe.each(yourlsEngines())`. `skipWithoutMysql` mirrors `skipWithoutDatabase`: locally the suite runs for the engines that are configured and skips without any; in CI a missing variable fails.
- **YOURLS fixture** (`src/server/test/yourls.ts`): `YOURLS_DDL(prefix)` is the three `CREATE TABLE` statements of YOURLS 1.10 (`url`, `log`, `options`: the column names, types and collations of YOURLS's `includes/functions-install.php`, written out as schema facts); `YOURLS_DDL_UPGRADED(prefix)` is the variant of an installation upgraded from before 1.7, whose `log.shorturl` is `varchar(200)` in `utf8mb3` with `utf8mb3_general_ci`. `createYourlsFixture(engine, { prefix, links, clicks, ddl?, omitColumn? })` creates a database `yourls_t_<random>` and a user `ro_<random>` with `SELECT` on `url` and `log` only, inserts the rows in a session with `sql_mode = ''` (MySQL 8.4's default strict mode refuses the zero dates the fixture needs), and answers `{ url, password, drop }` (the URL holds no password). `STANDARD_FIXTURE` holds one row for every case below. `generateYourlsData(seed, sizes)` is deterministic and answers the rows with the report numbers they must give (issue 8).
- **Fake server** (`src/server/test/fake-mysql.ts`): a `mysql2` test server that answers the handshake with an authentication switch to `mysql_clear_password` and records what the client sends.
- **CI**: the `test` job gets two services, each pinned by digest and with a health check: `mariadb:10.11` on port 3306 and `mysql:8.4` on port 3307, whose throwaway root passwords come from the job's own `env` like the PostgreSQL one; `YOURLS_TEST_MYSQL_URL` and `YOURLS_TEST_MYSQL8_URL` point at them as `root` with those passwords. No other job has them. Locally: `docker compose -f compose.yaml -f compose.dev.yaml --profile importer up -d mariadb mysql`; both publish on `127.0.0.1` only (`3306` and `3307`) and read `${MARIADB_ROOT_PASSWORD:-}` and `${MYSQL_ROOT_PASSWORD:-}`, so `docker compose config` works without them and the containers refuse to start until they are set.

**`STANDARD_FIXTURE`** (prefix `yourls_`, `PUBLIC_URL` `https://sho.rt`, retention 180, `SITE_TIMEZONE` `Europe/Berlin`, clock fixed at `2026-12-17T12:00:00Z`): `abc` (counter 10, 7 log rows, some before and after the cut-off) and `ABC` (counter 3, 5 rows: total raised); `hello-world`; `4f` (sequential); `frag1` and `frag2` (`https://example.test/p#a`, `…#b`); `dup1` and `dup2` (the same URL); `ftp1` (`ftp://example.test/f`); `mail` (`mailto:a@example.test`); `inv` (`http:///x`); `long` (a URL of 2,100 characters) and `padded` (a URL of 2,046 characters with three leading spaces, imported); `loop` (`https://sho.rt/x`); `admin` (reserved); `bad.kw` (invalid character); `taken` (a Shortforge link `taken` of another user, with another URL, exists before the run); `notitle` (empty title) and `bigtitle` (5,000 characters with tags); `zero` (zero timestamp); log rows for `xyz` and `Abc` (orphans), one row of `abc` with a zero `click_time`, one row `abc ` (trailing space); clicks with `country_code` `DE`, `''`, `eu`, `XX` and `ß` (stored in the fixture as two bytes of a `char(2)`); referrers `direct`, `''`, `https://news.example.test/a?b=1`, `http://192.168.1.1/`, a 200-character cut URL; user agents of Firefox on Windows, Safari on iOS and a crawler; addresses in the fixture country file's networks (`81.2.69.10` GB, `2001:218::1` JP) and outside it.

| Issue | Unit | Integration (PostgreSQL, and both source engines for the importer) | Contract and end to end |
|---|---|---|---|
| 1 Operator commands | `runCli` for every row of its table (fakes count calls; unknown and extra arguments give the usage on stderr and 2; `help` on stdout and 0); `parseResetArgs` (no name, two names, an unknown flag: 2); `readHiddenTwice` with a fake terminal (mismatch 1, Ctrl-C 1, nothing echoed); `readPasswordLine` (`\r\n` stripped, 4 KiB + 1 refused, an empty line passed on to the rule); `prepareCommand` runs exactly `COMMAND_STEPS` (spies on the step functions; no setup token, no `createApp`, no scheduler, no listen), logs to the given stream and answers `applied`; serializer: a `pg` error, a `mysql2`-like error (`sqlMessage` with a user and host), a system error (`connect ECONNREFUSED 10.0.0.5:3306`), an `ERR_TLS_CERT_ALTNAME_INVALID` error whose message names `db.example.internal`, and a plain `Error` whose `cause` is that TLS error, each logged without the host, user or address at any level; the crash handlers write through it and exit 1; `printable` with an escape sequence and `safeCode` with `ER_X; rm` | `migrate` on an empty database prints the five tags, a second run prints `Nothing to apply`, both exit 0, and an unknown applied migration exits 1; `user:reset-password` with `--password-stdin` changes the hash, deletes the user's sessions, keeps the keys, writes `user.password_reset` with actor `operator` on the log stream, prints the success line on stdout and exits 0; an unknown user exits 1 before reading the password; an 11-character password exits 1 with the rule text and leaves the hash; `import-yourls` hands every argument after its name, unchanged, and the `io` to `runImportCommand` (a fake) and returns its code | CI `e2e` job, after the stack is up: `docker compose run --rm -T shortforge migrate` prints `Nothing to apply` and exits 0; `docker compose run --rm -T shortforge import-yourls` exits 2; `docker compose run --rm -T shortforge nope` exits 2 |
| 2 Command shell and reader | `parseImportArgs` for every flag, default, `=` form, repeated flag and each message of the usage table (exit 2); `--prefix ""` accepted, 65 characters refused; `--batch-size` `0`, `1001`, `1e2`, ` 5` refused; `parseSourceUrl` for every rule: a password in `--mysql-url` and in `YOURLS_MYSQL_URL` is 2; `ssl=required` accepted for `127.0.0.1`, `10.1.2.3`, `yourls-db` and `host.docker.internal`, refused for `db.example.com` and `203.0.113.5`; `ssl-ca` without `verify` or relative refused; for every case, stdout, stderr and thrown texts hold none of the user, host, password or database name of the input | Against the fixture, on each engine: the reader connects with the `SELECT`-only user; inside the source transaction an `INSERT` fails (a test-only raw query on the same connection); the server's general query log for the run holds only `Query` entries (besides `Connect` and `Quit`) whose texts are `SELECT`, `SET SESSION TRANSACTION READ ONLY` and `START TRANSACTION`; a fixture without `title` exits 1 naming the column; a wrong prefix exits 1 naming the table; a `url.keyword` with a case-insensitive collation exits 1; a wrong password exits 1 with `ER_ACCESS_DENIED_ERROR` and no user or host in any output; a closed port exits 1 with `ECONNREFUSED`; `ssl=verify` against the engine's self-signed certificate exits 1 with a TLS code and no host; the fake server's `mysql_clear_password` request ends with `AUTH_PLUGIN_REFUSED` and the server received no password; `readLinks` answers `ABC` before `abc` with a page boundary between them; `readClicks` of a link with 2,500 clicks answers 1,000, 1,000 and 500 and ignores `abc `, on the current and on the upgraded `log` table; the command at this stage prints the counts it found and writes nothing to PostgreSQL | — |
| 3 Contract sweep | `docs-links.test.ts`: the mapping document's rows | The sweep as described: the case table equals the OpenAPI operations; every success and error case passes `expectContract` and is documented; 401, 403 and 405 for every operation; each documented error status produced or listed in `UNREACHABLE`; the absence tests; no address field in any schema or body; the replacements | It is the contract suite |
| 4 Link import | `baseClicks` (counter above, equal to and below the rows); `cutTitle` at 999, 1,000 and 1,001 code points with surrogate pairs; `parseYourlsTime` (valid, zero, `1969-12-31 23:59:59`); `skipReasonOf` for every code and `existing`; `DryRunLedger` (keyword taken, URL hash duplicate, duplicates allowed); `formatReport` (the example above, the dry-run title, the early-stop line, reasons in order and only above 0); the 1,000-line cap with `and 1 more` | On each engine, a full import of `STANDARD_FIXTURE` with `skip`: every reason counted, `abc` and `ABC` two links, `hello-world` and `4f` kept, `frag1` and `frag2` both imported, `dup2` `url_duplicate` (and both imported with `ALLOW_DUPLICATE_URLS=true`), `long` `url_too_long` and `padded` imported trimmed, `created_at` equal to the UTC timestamps, `zero` at 1970, titles kept, cut and cleaned, an empty title `null`, no outbound connection (guard), `created_by` the owner. With `rename`: `taken`, `admin` and `bad.kw` renamed to 6-character keywords in the rename pass and listed, `ftp1` still skipped; with a stubbed random keyword equal to a later fixture keyword (`zzz001`), that fixture link still gets its own keyword and the rename draws again. Re-runs: a second run with `skip` and with `rename`, with duplicates off and on, imports nothing, reports the renamed links as `already_imported` (not `url_duplicate` or `keyword_taken`) and changes no row (a snapshot of `links`, `click_events` and `click_daily` before and after). A failure forced in batch 2 (batch size 3) leaves batch 1, prints the report and the stop message, exits 1, and a re-run ends with the same rows as an uninterrupted run; an aborted signal does the same with `interrupted`. `--dry-run` changes no row and prints the same numbers as the real run that follows, also for a duplicate URL and a renamed keyword split across batches; a dry run of 7,000 generated links (more than the CI service's default `max_locks_per_transaction` of 64 × `max_connections` of 100) completes, and `pg_locks` of the importer's backend, read in `afterBatch`, never exceeds the batch size plus 10 (a real run of 600 links is checked the same way; it commits each batch, so more links add only time). A source error forced in batch 2 keeps batch 1 and is audited as `source`; a signal while a source statement is still running stops the run at once; a statement over the query timeout (shortened for the test) is a `SourceError`. Exactly one `import.completed` line per run (real, dry with `dryRun: true`, failed) with only the allowed fields and the owner as actor, and no `link.created` line; exit 0 with skips | — |
| 5 Deployment hardening | `deployment.test.ts` (reads the Compose files and workflows with `yaml`): every service has `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, a `pids_limit` and sized `tmpfs`; only `db` and `caddy` add capabilities, and only those named; `shortforge` has no `env_file` and its environment keys equal `VARIABLE_NAMES` plus `DATABASE_URL` and `NODE_OPTIONS`; the image needs `SHORTFORGE_VERSION`; `DATABASE_URL` uses `SHORTFORGE_DB_USER`; `db` mounts `initdb/10-shortforge-role.sh` read-only; the script has no `set -u`, uses `\getenv`, checks equal names and the hexadecimal password, and revokes `CONNECT` on `postgres`; the `proxy` network has IPv6 and `TRUST_PROXY` names both Caddy addresses; every image of the Compose files and of `ci.yml`'s services is pinned by digest and the PostgreSQL digests are equal; every `uses:` of every workflow is pinned to a 40-character commit; the locked `mysql2` version is at least the minimum; every `.grype.yaml` exception has a reason and a date; no workflow-level `POSTGRES_*` variable remains | — | CI `build`: no package manager in the image, the scan, the new Compose cases, the overlays, the init script refusals; CI `e2e`: every existing browser flow on the hardened stack with the application role, the role, owner and environment checks, and the Caddy and IPv6 check |
| 6 README | `readme.test.ts`: the names in the configuration table equal `VARIABLE_NAMES`; every name of `VARIABLE_NAMES` appears in `.env.example`; every `${NAME` of the shipped Compose files appears in the Compose-only table; every `docker compose run` example of an operator command keeps stderr in `operator-audit.log`; `docs-links.test.ts`: every relative link and `#anchor` of `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/*.md`, `docs/architecture/*.md` and `docs/adr/*.md` resolves, and the README links the mapping document and the "Moving from YOURLS" section | — | The quick start on a clean machine and one backup and restore, run by hand and noted in the pull request |
| 7 Click import | `chooseCountry` (`DE`, `de`, `''`, `EU`, `XX`, `1A`, `ß`, with and without a derived country); `referrerOf` (`direct`, `DIRECT`, `''`, a URL); day cutting with `dayOf` for clicks at 22:59:59 and 23:00:00 UTC in `Europe/Berlin` (winter), 23:59:59 and 00:00:00 UTC in `UTC`, and 04:59:59 and 05:00:00 UTC in `America/New_York` (winter); the cut-off with retention 180 and 0; `formatReport` with the click lines | On each engine and on the upgraded `log` table: clicks after the cut-off are events with only the five coarse fields (Firefox, Windows, desktop; the crawler as `bot`; `DE` kept; `eu`, `''` and `ß` derived from the address or `null`; `direct` and the private referrer as none; `news.example.test` as host); clicks before it exist only in `click_daily`, on the right day; `click_count` of each link equals the counter (`ABC` raised to 5); the sum of `click_daily.count` per link is at most `click_count`; every report line equals the fixture's counts, orphans 2; skipped links import no click; a renamed link carries the clicks of its YOURLS keyword; retention 0 makes every click an event; a re-run adds no click; a dry run calls neither `recordClick` nor `recordHistoricalDays` (spies); the privacy scan (`expectNoTrace`) of every table, every captured log line, stdout and stderr finds none of the fixture addresses, user agents or referrer paths; `readme.test.ts` gains the section's links | No browser flow: no screen changes (the release check imports through the image) |
| 8 Release checks | `evaluateReleaseCheck`: a passing sample; a p95 of 50.0 ms fails; a failed request fails; 1 % of failed load requests passes and one more fails; server lines at 95 % of the redirects pass and one fewer fails; an `OOMKilled` container fails; a restart fails; a peak sum of 1,537 MB fails; a report that differs fails; the result writer leaves out planted secrets; `measureLatency` with `keywords` cycles them and refuses both or neither of `keyword` and `keywords`; the summary table format | — | `release-check.yml` run on the candidate before tagging; the release jobs themselves on `v1.0.0`; the maintainer's run on the reference machine |

**Rehearsal with a stock YOURLS** (before `v1.0.0`, by hand; its notes become the release asset `yourls-rehearsal.md`): the official `yourls` image with `mysql:8.4`, installed through its install page, a few links created through its API (the sample links included), clicked through its redirects with several user agents and referrers; a `SELECT`-only reader created as the README says; then a dry run and a real run of `shortforge import-yourls` from the release candidate through `compose.import-network.yaml`, and a comparison of the report, the imported links and their click totals with the YOURLS admin. CI already runs the same reader against MySQL 8.4 and MariaDB 10.11 with YOURLS's own table definitions (decision 20); the rehearsal adds what CI cannot: the image's real install and upgrade path, its own MySQL user and authentication, and its data written by YOURLS itself.

### Build order

| # | Issue | Depends on | Pairs with | Delivers |
|---|---|---|---|---|
| 1 | #26 Operator commands | M4 | 3 | `run-cli.ts`, `commands/`, `prepareCommand`, crash handlers, serializer rules, README "Operator commands", e2e smoke steps |
| 2 | #59 Command shell and reader | 1 | 5 | `importer/` with `args.ts`, `source-url.ts`, `source.ts`, the shell of `run.ts`; `createImportDeps`; `mysql2`; lint rules; `test/yourls.ts`, `test/fake-mysql.ts`; CI MariaDB and MySQL services; dev `importer` profile |
| 3 | #32 Contract sweep and mapping | M4 | 1 | `api-contract.integration.test.ts`, `yourls-absence.integration.test.ts`, `docs/yourls-api-mapping.md`, the first `docs-links.test.ts`, README link |
| 4 | #60 Link import | 2 | 6 | Batches, links, the rename pass, the dry-run ledger, report, progress, audit, failure and signal handling |
| 5 | Deployment hardening | M4 | 2 | `compose.yaml`, `compose.caddy.yaml`, `initdb/10-shortforge-role.sh`, `.env.example`, Dockerfile, `.grype.yaml`, CI changes, `deployment.test.ts`, README "Security of the deployment", infrastructure document |
| 6 | #27 README | 1, 5 | 4 | The README sections of issue 6, `VARIABLE_NAMES`, `readme.test.ts`, the full `docs-links.test.ts` |
| 7 | #61 Click import and "Moving from YOURLS" | 3, 4, 6 | — | Click mapping, orphans, the click lines, `compose.import*.yaml`, the README section |
| 8 | #29 Release checks | 5, 6, 7 | — | `release-check.ts` and its parts, `compose.release-check.yaml`, `latency.ts` keywords, `release.yml` (`verify`, `publish`), `release-check.yml`, infrastructure "Release" steps and repository settings |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The pairs, in order, are (1, 3), (2, 5) and (4, 6); 7 and 8 run alone:
- In (1, 3), issue 1 works in `cli.ts`, `run-cli.ts`, `commands/` and `operations/`; issue 3 adds test files and one document. Both add one README line; the second to merge rebases.
- In (2, 5), issue 2 adds the `test` job's source services and the `importer` profile of `compose.dev.yaml`; issue 5 changes `compose.yaml`, `compose.caddy.yaml`, the Dockerfile, the job variables and the `build` and `e2e` jobs. Both touch `ci.yml` and `.env.example`; issue 5 merges second and rebases, because it moves the database variables of every job.
- In (4, 6), issue 4 stays in `importer/`; issue 6 in the README, `config.ts` and two tests. Issue 6 writes the "Moving from YOURLS" heading with a placeholder that issue 7 fills.
- After 8, the release pull request sets `1.0.0` in `package.json` and `.env.example`; the maintainer reviews the milestone, sets the repository settings of issue 8, runs the release check on the reference machine and the stock YOURLS rehearsal, and pushes `v1.0.0`.

## Decisions

1. **The importer is a module behind one function.** `runImportCommand(argv, io, prepare)` parses its arguments before anything is connected, gets its dependencies from `prepare` (startup steps 1 to 3 and the same `createLinks` and `createStats` composition as the server), and returns 0, 1 or 2; it never throws or exits ([ADR 0016](../adr/0016-yourls-importer.md), [ADR 0002](../adr/0002-single-application-and-database.md)).
2. **Operator commands run steps 1 to 3 and log to stderr.** `prepareCommand` shares the first three startup steps with `serve` and never starts the listener, the setup token or the scheduler; commands keep stdout for their result, and the README keeps their stderr in an operator audit file. Recorded in [ADR 0031](../adr/0031-logging-health-and-operator-command-output.md), which supersedes ADR 0013.
3. **No password on a command line or in a URL.** `user:reset-password` prompts twice without echo or reads one line from stdin; the importer takes its password only from `YOURLS_MYSQL_PASSWORD` and refuses a URL that holds one ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).
4. **Nothing of the source connection is printed or logged.** Fixed messages and sanitised codes; `SourceError` carries a code and nothing else; the `err` serializer drops the messages of driver, network and TLS errors at every cause level ([ADR 0031](../adr/0031-logging-health-and-operator-command-output.md)).
5. **One read-only snapshot, the server's own time zone.** A read-only session and one consistent-snapshot transaction; the session time zone is left at the server default, because YOURLS wrote its `TIMESTAMP` values through it; all times are then read as UTC. This replaces the session time zone `+00:00` of the importer's earlier specification, which would shift every link time on a server not running in UTC ([ADR 0016](../adr/0016-yourls-importer.md)).
6. **A careful driver configuration.** Text-protocol queries with escaped values, rows as arrays, no run-time code generation, local files off, no multi-statements, values cut in SQL, the clear-text password plugin refused, `ssl=verify` with an optional CA file, `ssl=required` and the server key request only for hosts whose every resolved address is loopback or private, with the connection pinned to those addresses, and a minimum `mysql2` version above its 2024 advisories ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)).
7. **Exact keyword matching on an index, also on upgraded tables.** `=` finds the rows by index; equal length removes the trailing-space match; a comparison of the bytes, with the keyword converted to the log column's own character set, makes case exact even in a case-insensitive upgraded table (amended from a `_bin` collation, which MySQL 8.4 drops, see "Bytes, not a `_bin` collation"); key-set paging by keyword and by `click_id`, 1,000 clicks a page ([ADR 0016](../adr/0016-yourls-importer.md)).
8. **Batches are the unit of resumption; a dry run rolls back each batch.** Real runs commit each batch; a re-run skips what is there by keyword and URL, and renamed links by owner, URL and creation time before `createLink` is called. A dry run rolls each batch back and remembers keywords and URL hashes in a ledger, so its numbers equal a real run's and no lock outlives a batch ([ADR 0004](../adr/0004-data-model-integrity.md)).
9. **Renames in a final pass.** Links whose keyword cannot be used are renamed after every link has been tried with its own keyword, so a random keyword never takes one a YOURLS link still needs ([ADR 0018](../adr/0018-random-generated-keywords.md)).
10. **All rules through `createLink`, all clicks through stats.** The importer copies no link rule and writes no statistics table; refusal codes become skip reasons; only `url_too_long` on a cut value is decided by the importer, from the length MySQL reports; titles are cut first so they are never refused ([ADR 0004](../adr/0004-data-model-integrity.md), [ADR 0008](../adr/0008-privacy-friendly-analytics.md)).
11. **Country and referrer of a YOURLS click.** The stored code counts only when it is two ASCII letters before upper-casing and not a placeholder (`EU`, `AP`, `XX`, `ZZ`); `direct` and empty referrers are none; the rest goes through the live derivation ([ADR 0008](../adr/0008-privacy-friendly-analytics.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)).
12. **Unknown times are fixed values.** A zero link time becomes 1970-01-01 UTC, so it is the same on every run; a zero click time is not a click.
13. **Interruption keeps the 0/1/2 contract.** The first signal rolls back the open batch and exits 1 with the report; a second one exits 130 at once.
14. **Compose overrides for reaching YOURLS.** `docker compose run` has no network option, so `compose.import.yaml` (host gateway) and `compose.import-network.yaml` (an external network) ship with each release; the credentials pass only with `-e NAME` ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)).
15. **A contract sweep tied to the OpenAPI document.** One case table keyed by operation must equal the document's operations, with one success and one error each, both documented; every operation also gets its 401, 403 and 405, every documented error status is produced or explained, and the absence and privacy checks run over the same set ([ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md), [ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)).
16. **One mapping document.** `docs/yourls-api-mapping.md` is the only copy of the YOURLS mapping; the README and, in M6, the API reference page link to it.
17. **Least privilege in Compose.** A non-superuser owner role created by a read-only init script that checks its inputs and keeps the password out of process arguments; an explicit variable list per service; read-only, capability-free containers with process and `tmpfs` limits; IPv6 on the Caddy network; a required `SHORTFORGE_VERSION`; database variables scoped to the CI job that needs them ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)).
18. **Scan on every pull request; verify, then publish.** Grype in CI's `build` job; actions pinned by commit with explicit tool versions; a release `verify` job without write rights builds once, checks latency, memory and an import on the Compose limits, scans and makes an SPDX SBOM; a `publish` job in the `release` environment pushes exactly that image, attests its provenance and creates an immutable release from a protected tag; no package manager in the runtime image ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md), [ADR 0024](../adr/0024-ci-checks.md), [ADR 0022](../adr/0022-infrastructure-and-releases.md)). The memory verdict is no container killed or restarted and at most 1,536 MB for all peaks together; the latency verdict is a p95 under 50 ms at the server and through Caddy ([ADR 0010](../adr/0010-container-deployment-and-configuration.md), [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md)).
19. **The deployment hardening is its own issue.** It was split from #29 so that it merges before the README (issue 6) and the release check (issue 8): the README is written once against the final Compose files, the release check measures what ships, and each pull request stays reviewable. #29 keeps the release measurements, the release workflow and the SBOM. Consequences: issue 5 has its own tracker issue and pull request; it pairs with issue 2; issue 6 depends on it; the README's security section and the infrastructure document's roles and hardening come from it.
20. **The importer is tested on MariaDB 10.11 and MySQL 8.4.** The official YOURLS image and the rehearsal use MySQL, whose default authentication (`caching_sha2_password`, which `mysql2` completes without TLS only for a local or private host, by fetching the server's key; a remote host needs `ssl=verify`), strict SQL mode, `information_schema` key names and prepared-statement `LIMIT` handling differ from MariaDB's; many YOURLS installations run on MariaDB. Consequences: the CI `test` job has two source services pinned by digest (`mariadb:10.11` on 3306, `mysql:8.4` on 3307) with job-scoped throwaway passwords; two test URL variables (`YOURLS_TEST_MYSQL_URL`, `YOURLS_TEST_MYSQL8_URL`); every importer integration file runs once per engine with `describe.each(yourlsEngines())`; the fixture inserts with `sql_mode = ''`; the source uses text-protocol queries and aliased `information_schema` columns; the dev `importer` profile has both databases on `127.0.0.1`; CI takes about 20 seconds longer; the hand-run rehearsal checks only what CI cannot (decision record in [ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)).
21. **The README is checked by tests.** The configuration table, `.env.example` and the Compose variables are compared with the schema, every operator command example keeps its audit output, and every documentation link and anchor must resolve.

## Open questions

None. The two questions of the first draft are decided: the deployment hardening is its own issue (decision 19), and the importer is tested on MariaDB 10.11 and MySQL 8.4 (decision 20).
