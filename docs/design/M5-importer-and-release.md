---
milestone: M5
status: proposed
date: 2026-12-17
---
# Importer and release: technical design

## Scope

M5 lets YOURLS users move to Shortforge with their links and click history, gives operators the commands they run in the container, checks every API answer against its contract, hardens the Compose deployment, completes the README, and measures and publishes the first release ([ADR 0019](../adr/0019-build-order.md), [ADR 0016](../adr/0016-yourls-importer.md)). It builds on [M1-foundation.md](M1-foundation.md), [M2-accounts-and-setup.md](M2-accounts-and-setup.md), [M3-links.md](M3-links.md) and [M4-redirects-and-statistics.md](M4-redirects-and-statistics.md) and uses their interfaces unchanged unless this document says otherwise: the startup steps and `runStartup`, `runMigrations`, `createLogger` and the `err` serializer, `audit()` and its allow list (which already holds the importer's fields), the string catalogue, `findUserByUsername`, `resetPassword` and `OPERATOR` (accounts), `createLinks().createLink` with its `tx`, `createdAt`, `clickCount`, `skipTitleFetch` and `audit: false` options, `findByKeyword` and `findByUrl` (links), `createStats()` with `deriveClickFields`, `recordClick(linkId, fields, { occurredAt, tx })` and `recordHistoricalDays(linkId, days, { tx })` (stats), `dayOf` (`src/shared/days.ts`), the scheduler step that only `serve` runs, `scripts/latency.ts` with `measureLatency`, the test helpers `expectContract`, `expectNoTrace`, the outbound-connection guard, the authentication matrix and the e2e set-up.

M5 starts once every M4 issue has merged. It covers eight issues, numbered here in dependency order; the rest of the document calls them "issue 1" to "issue 8":

1. **#26 Operator commands: migrate, reset password and import.**
2. **#59 Import command, read-only MySQL reader, MariaDB fixture and CI service.**
3. **#32 Contract tests across features, absence of YOURLS formats and YOURLS mapping.**
4. **#60 Link import: batches, link rules, rename, idempotent re-runs, report and audit.**
5. **Deployment hardening: database role, container limits, IPv6, pinned version, image scan and SBOM.** A new issue, split from #29 (open question 1); until it is opened, its work belongs to #29.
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
    source-url.ts                   issue 2: parseSourceUrl (pure): mysql:// URL and password rules
    source.ts                       issue 2: openYourlsSource; the only file that imports mysql2
    mapping.ts                      issues 4, 7: baseClicks, cutTitle, printableKeyword, chooseCountry,
                                    referrerOf, parseYourlsTime, skipReasonOf (pure)
    run.ts                          issue 2: the shell (owner, connect, schema, counts);
                                    issue 4: batches and links; issue 7: clicks and orphans
    report.ts                       issue 4: ImportTotals, formatReport, formatProgress (pure);
                                    issue 7: the click lines
  operations/
    startup.ts                      issue 1: prepareCommand and COMMAND_STEPS; steps 1 to 3 shared with serve
    crash.ts                        issue 1: installCrashHandlers
    logger.ts                       issue 1: the err serializer also drops the message of mysql2 and
                                    Node system errors
    config.ts                       issue 6: exports VARIABLE_NAMES for the README test
    index.ts                        issue 1: prepareCommand, CommandContext, COMMAND_STEPS,
                                    installCrashHandlers; issue 6: VARIABLE_NAMES
  test/
    yourls.ts                       issue 2: YOURLS DDL, createYourlsFixture, skipWithoutMysql;
                                    issues 4, 7: STANDARD_FIXTURE; issue 8: generateYourlsData
    import.ts                       issue 4: importDeps for a test database, runImportForTest (captured io)
  api-contract.integration.test.ts  issue 3: the contract sweep
  yourls-absence.integration.test.ts issue 3: removed YOURLS formats and fields
  operations/readme.test.ts         issue 6: README and .env.example against the configuration schema
  docs-links.test.ts                issue 6: relative links and anchors of the documentation resolve
  operations/deployment.test.ts     issue 5: Compose keys, hardening, environment lists, digests
scripts/
  latency.ts                        issue 8: measureLatency accepts a list of keywords
  release-check.ts                  issue 8: the release check (command line)
  release-check/evaluate.ts         issue 8: evaluateReleaseCheck (pure), thresholds
  release-check/stack.ts            issue 8: Compose, setup, memory sampling, log reading
docs/
  yourls-api-mapping.md             issue 3: YOURLS API calls and their Shortforge equivalents
  architecture/infrastructure.md    issues 5 and 8: roles, hardening, IPv6, release steps
Dockerfile                          issue 5: npm, npx, yarn and corepack removed from the runtime stage
compose.yaml                        issue 5: roles and init script, explicit environment, hardening,
                                    required SHORTFORGE_VERSION
compose.caddy.yaml                  issue 5: IPv6, Caddy hardening and memory limit, TRUST_PROXY
compose.dev.yaml                    issue 2: mariadb service under the `importer` profile
compose.import.yaml                 issue 7: host.docker.internal for an importer run
compose.import-network.yaml         issue 7: joins the importer run to the YOURLS database's network
compose.release-check.yaml          issue 8: one CPU per service, the YOURLS source database
.env.example                        issue 5: new database variables, SHORTFORGE_VERSION;
                                    issue 2: the development MariaDB values
.grype.yaml                         issue 5: scan settings and accepted exceptions (empty at first)
.github/workflows/ci.yml            issue 2: MariaDB service in `test`; issue 5: digests, image scan,
                                    deployment checks, new e2e variables; issue 1: command smoke steps
.github/workflows/release.yml       issue 8: one job: build, check, scan, SBOM, push, GitHub release
.github/workflows/release-check.yml issue 8: the same check by hand on any branch (workflow_dispatch)
package.json                        issue 2: mysql2; issue 5: yaml (dev); issue 8: release:check script
eslint.config.js                    issue 2: importerModule pattern, mysql2 only in importer/source.ts
README.md                           issues 1, 3, 5, 6, 7 (see "README")
```

**importer** owns the command `import-yourls`: its arguments, the read-only connection to the YOURLS database, the batches, the mapping of YOURLS rows to calls of links and stats, the report and the `import.completed` audit event. It writes PostgreSQL only through `links.createLink`, `stats.recordClick` and `stats.recordHistoricalDays`; it reads it only through `findByKeyword`, `findByUrl` and `findUserByUsername`. It stores nothing between runs: a link with the same keyword and the same long URL means "imported".

**commands** holds `migrate` and `user:reset-password`, and `withCommandContext`, which every operator command uses: it runs the startup steps 1 to 3 through `prepareCommand` of operations, runs the command, and closes the pool.

**operations** gains `prepareCommand` (steps 1 to 3 for commands, logging to stderr), the crash handlers, and the serializer rule for MySQL and system errors.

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

ESLint (issue 2): an `importerModule` pattern joins the catch-all, so other modules reach it only through `index.js`, and `links`, `stats`, `accounts`, `operations`, `api` and `redirect` refuse it; `mysql2` is refused everywhere except `src/server/importer/source.ts`, `src/server/test/yourls.ts` and `scripts/**`. The lint fixture test gains: `links` importing the importer fails; `importer/run.ts` importing `mysql2` fails; `importer/run.ts` importing `../links/create.js` fails.

### Dependencies added in M5

| Package | Kind | Reason |
|---|---|---|
| `mysql2` (MIT), exact version of the current 3.x line | runtime | Reads the YOURLS database ([ADR 0016](../adr/0016-yourls-importer.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)); used by the importer command only, issue 2 |
| `yaml` (ISC) | development | Reads the Compose files in `deployment.test.ts`, issue 5 |

Grype and Syft run as GitHub Actions pinned by commit, not as packages ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)). `mysql2` appears in the About screen's third-party list automatically.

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
    out([stdout: report, migration names, messages])
    err([stderr: progress, JSON log lines, import.completed])
    ci([CI and release workflow])
    check[scripts/release-check.ts]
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
    ci --> check
    check --> stack
    check -- import-yourls --> stack
    ci --> gh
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
  applied: string[];       // tags of the migrations applied by step 2, in order
  version: string;
}
/** Steps 1 to 3 of the startup sequence; reports a failure itself and answers null. */
export function prepareCommand(options: {
  env: NodeJS.ProcessEnv;
  stderr: NodeJS.WritableStream;
  signal?: AbortSignal;
}): Promise<CommandContext | null>;
```

- `startup.ts` keeps one implementation of the first three steps; `serve` and `prepareCommand` both call it. `prepareCommand` runs exactly `COMMAND_STEPS`: it never generates a setup token, never builds the app, never listens and never creates the scheduler.
- **Logs go to stderr.** The logger is `createLogger(config.logLevel, pino.destination(2))` (M1's optional stream argument), so stdout carries only the command's own result (migration names, messages, the import report) and can be piped to a file. `serve` still logs to stdout ([ADR 0013](../adr/0013-logging-and-health.md)).
- The warnings of step 1 about `TRUST_PROXY` and an `http:` `PUBLIC_URL` concern the HTTP server and are written by `serve` only.
- A failure prints what M1 prints for the same step (the configuration message naming the variables, the database and migration messages) and answers `null`; the command then exits 1.
- `withCommandContext(run)` (`commands/context.ts`) calls `prepareCommand`, then `run(context)`, and closes the pool in `finally`. It installs no signal handler: a `SIGINT` during `migrate` ends the process, and PostgreSQL rolls back the open migration transaction.

### Crash handlers (operations `crash.ts`, issue 1)

`installCrashHandlers(proc)` registers `uncaughtException` and `unhandledRejection` handlers for every command, `serve` included. Each writes one `fatal` line `process.crashed` with `{ err }` through the current logger, or, before step 1 has made one, one JSON line `{"level":60,"msg":"process crashed","err":…}` built with `serializeErr` on stderr; then it exits with 1. The error goes through the serializer like any other, never as raw text.

The `err` serializer (M1) gains two cases in `isDatabaseError`, so their messages are dropped and only class, code and stack lines are kept:
- an error of `mysql2` (it has `sqlState`, `sqlMessage`, or a numeric `errno` with `fatal`): its message can hold the MySQL user and host;
- a Node.js system error (it has `syscall`): `connect ECONNREFUSED 10.0.0.5:3306` names a host and port.

### `shortforge migrate` (issue 1)

After `prepareCommand` (whose step 2 applies the migrations): prints each tag of `applied` on its own line on stdout, or `Nothing to apply` when the list is empty, and exits 0. Any failure of the preparation exits 1 with M1's message. `docker compose run --rm shortforge migrate` works against the Compose database.

### `shortforge user:reset-password` (issue 1)

```
shortforge user:reset-password USERNAME [--password-stdin]
```

1. **Arguments** (`parseResetArgs`): exactly one username and at most the flag `--password-stdin`; anything else exits 2 with the usage `t('commands.resetUsage')`. A password is never an argument: there is no flag for it.
2. **Preparation**: `withCommandContext`.
3. **The user**: `findUserByUsername(db, username)`; unknown prints `No user is named {username}.` (the name shown as printable characters only, as `printableKeyword` does) and exits 1, before any password is asked.
4. **The password**:
   - without the flag: stdin must be a terminal, else exit 2 with `No terminal to ask for the password: use --password-stdin.`. Two prompts on stderr, `New password: ` and `Repeat the new password: `, read in raw mode without echo; Enter ends one; Ctrl-C prints `Cancelled.` and exits 1. Two different answers print `The passwords do not match.` and exit 1;
   - with the flag: one line from stdin, at most 4 KiB (a longer line exits 1 with `The password is too long.`), without its line end (`\n` or `\r\n`). Use it with `docker compose run --rm -T`.
5. **The reset**: `resetPassword(db, username, password)` (M2): the same password rule as everywhere, a new hash, every session of the user deleted, API keys kept, audit event `user.password_reset` with the actor `operator` (on stderr). A `ProblemError` of kind `validation` prints its field message from the catalogue and exits 1; `not-found` (the user was deleted meanwhile) exits 1 as in step 3.
6. **Success**: `Password changed. All sessions of the user were ended.` on stdout, exit 0.

The password is held in one string for the call and is never printed, logged or put in an error.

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
| `--mysql-url URL` | The YOURLS database: `mysql://USER@HOST[:PORT]/DATABASE[?ssl=required\|verify]` (`mariadb://` is accepted too) | Else the environment variable `YOURLS_MYSQL_URL`; the flag wins when both are set. One of the two is required |
| `YOURLS_MYSQL_PASSWORD` (environment only) | The password | Never a flag. A password written in the URL is accepted with a warning on stderr; a password in both places is a usage error |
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
| URL not parseable, scheme other than `mysql:` or `mariadb:`, no user, no host, no database name, a path deeper than the database name, a query parameter other than `ssl`, or `ssl` other than `required` or `verify` | `The YOURLS database URL is not valid: {rule}.` with one fixed rule text (`use mysql://user@host:port/database`, `the database name is missing`, `unknown parameter {name}`, `ssl must be required or verify`) |
| a password in the URL and in `YOURLS_MYSQL_PASSWORD` | `Give the password once: in YOURLS_MYSQL_PASSWORD or in the URL.` |
| `--prefix` with another character or over 64 characters | `--prefix may hold only letters, digits and _, at most 64 characters.` |
| `--batch-size` out of range or not digits | `--batch-size must be a whole number from 1 to 1,000.` |
| `--on-conflict` with another value | `--on-conflict must be skip or rename.` |
| `--owner` missing or empty | `--owner is required.` |
| an unknown flag | `Unknown argument {name}.`, where `{name}` is the part before any `=`, cut to 40 characters and shown as printable characters only, so a value typed after `=` is never echoed |
| an argument that is not a flag | `Unexpected argument at position {n}.` (the text itself is not echoed) |

A password inside `--mysql-url` prints on stderr: `Warning: the password is part of --mysql-url, and command lines are visible to other processes. Set YOURLS_MYSQL_PASSWORD instead.`

The user, password and database name are percent-decoded. The port defaults to 3306. `ssl=required` encrypts without checking the certificate; `ssl=verify` encrypts and checks it against Node's trusted authorities and the host name. Without `ssl` the connection is not encrypted (the README says when that is acceptable). **No text the importer prints, logs or audits contains the URL, the host, the user, the password or the database name**, and no error object of the source reaches the logger: a source failure is reported by its error code only.

#### Connection and reading (`source.ts`, issue 2)

`openYourlsSource(options)` opens one `mysql2` connection (the promise API) with:

| Option | Value |
|---|---|
| `connectTimeout` | 10,000 ms |
| `multipleStatements` | `false` |
| local files | off (`flags: ['-LOCAL_FILES']`, no `infileStreamFactory`) |
| `charset` | `utf8mb4` |
| `dateStrings` | `true`: `TIMESTAMP` and `DATETIME` values arrive as `YYYY-MM-DD HH:MM:SS` text and are never converted by the driver |
| `ssl` | absent, `{ rejectUnauthorized: false }` for `required`, `{ rejectUnauthorized: true }` for `verify` |
| `supportBigNumbers` | `true` (`clicks` is an unsigned 32-bit number; `COUNT(*)` results are converted with `Number()`) |

It then runs `SET SESSION TRANSACTION READ ONLY` and `START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT`, and keeps that one transaction until the end, so an import of a live YOURLS sees one consistent state and this connection cannot change anything. It issues only `SELECT` statements after that. The session time zone is **not** changed: YOURLS writes its link times as UTC text into a `TIMESTAMP` column without setting a session time zone, so MySQL converted them with the server's default zone; reading with that same default gives back the text YOURLS wrote. `click_time` is a `DATETIME` and is never converted. Both are then read as UTC. An `error` event of the connection is caught, recorded and ends the run as a source failure.

```ts
export interface YourlsLink { keyword: string; url: string; title: string | null; timestamp: string; clicks: number }
export interface YourlsClick { clickId: number; clickTime: string; referrer: string; userAgent: string; ipAddress: string; countryCode: string }
export interface YourlsSource {
  /** Missing table or column, by name; [] when the schema fits. */
  checkSchema(): Promise<{ table: string; column?: string }[]>;
  countLinks(): Promise<number>;
  /** Keyword order (binary); after: the last keyword of the previous page, or undefined. */
  readLinks(after: string | undefined, limit: number): Promise<YourlsLink[]>;
  /** Log rows of exactly this keyword with a valid click time. */
  countClicks(keyword: string): Promise<number>;
  /** The next 1,000 valid clicks of exactly this keyword after afterId, in click_id order. */
  readClicks(keyword: string, afterId: number): Promise<YourlsClick[]>;
  /** Log rows whose keyword matches no link exactly. */
  countOrphans(): Promise<number>;
  close(): Promise<void>;
}
```

The tables are `` `<prefix>url` `` and `` `<prefix>log` `` (the prefix is checked, then put between backticks). The options table is never read. The statements, with `?` parameters (`p_` stands for the prefix):

```sql
-- checkSchema: aliases keep the key names the same on MySQL and MariaDB
SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?);
-- needed: url (keyword, url, title, timestamp, clicks); log (click_id, click_time, shorturl,
-- referrer, user_agent, ip_address, country_code). url.ip is not read.

SELECT COUNT(*) AS n FROM `p_url`;

SELECT keyword, url, title, `timestamp`, clicks FROM `p_url`
 WHERE keyword > ? ORDER BY keyword LIMIT ?;          -- the first page has no WHERE

SELECT COUNT(*) AS n FROM `p_log`
 WHERE shorturl = ? AND CAST(shorturl AS BINARY) = CAST(? AS BINARY)
   AND click_time >= '1970-01-01 00:00:00';

SELECT click_id, click_time, referrer, user_agent, ip_address, country_code FROM `p_log`
 WHERE shorturl = ? AND CAST(shorturl AS BINARY) = CAST(? AS BINARY)
   AND click_time >= '1970-01-01 00:00:00' AND click_id > ?
 ORDER BY click_id LIMIT 1000;

SELECT COUNT(*) AS n FROM `p_log` l
 WHERE NOT EXISTS (SELECT 1 FROM `p_url` u
                    WHERE u.keyword = l.shorturl AND CAST(u.keyword AS BINARY) = CAST(l.shorturl AS BINARY));
```

`keyword` and `shorturl` use the `utf8mb4_bin` collation in YOURLS 1.8 to 1.10 (`includes/functions-install.php` of YOURLS), so `=` and `ORDER BY` compare code points and use the indexes. That collation ignores trailing spaces, so the `CAST(… AS BINARY)` term, evaluated on the rows the index found, makes the match exact: `abc` and `ABC` are different keywords, and `abc ` is not `abc`. Rows whose `click_time` is a zero or pre-1970 date are not clicks the importer can place in time; they stay out of `countClicks` and `readClicks` and are covered by the link total (see `base` below).

A database user with `SELECT` on the two tables and nothing else is enough; `information_schema` shows such a user exactly the tables it may read.

#### The run (`run.ts`)

In order:

1. Parse the arguments (exit 2 on a usage error). Start the clock.
2. `prepare()`; `null` exits 1 (the preparation reported why: configuration, PostgreSQL, migrations or settings).
3. **Owner**: `findUserByUsername(db, owner)`; none prints `No Shortforge user is named {owner}.` and exits 1 (`errorCode` `owner`).
4. **Connect** (`openSource`): a failure prints `Could not connect to the YOURLS database ({code}).`, where `{code}` is the driver's error code (`ER_ACCESS_DENIED_ERROR`, `ER_BAD_DB_ERROR`, `ECONNREFUSED`, `ETIMEDOUT`, `HANDSHAKE_SSL_ERROR`, …) or `unknown`, and exits 1 (`connection`).
5. **Schema**: a missing table prints `Table {prefix}url was not found. Check --prefix.`; a missing column prints `Column {column} of table {table} was not found. Upgrade YOURLS to 1.8 or later before importing.`; exit 1 (`schema`).
6. **Fix the run's constants**: `startedAt = now()`; `cutoff = startedAt − CLICK_RETENTION_DAYS × 86,400,000 ms` (whole days of 24 hours, as the retention task of M4 counts them; with `0` there is no cut-off and every click is an event); `total = countLinks()`.
7. **Batches** (below) until `readLinks` answers fewer rows than the batch size.
8. **Orphans**: `countOrphans()`.
9. Print the report, write the audit event, close the source, exit 0.

Any failure after step 3 still prints the report so far and writes the audit event, then exits 1.

#### Batches and links (issue 4)

A batch is `--batch-size` links read with one `readLinks` call, with their clicks, written in **one PostgreSQL transaction** (`db.transaction`) and committed at its end ([ADR 0004](../adr/0004-data-model-integrity.md)). Within it, each link runs through `createLink`, which uses a savepoint of that transaction, so a refused link leaves the batch usable.

With **`--dry-run`**, the whole run is one outer PostgreSQL transaction in which each batch is a savepoint; links are created exactly as in a real run, clicks are read, classified and counted but not written, and the outer transaction is rolled back at the end. Duplicates and taken keywords across batches are therefore found exactly as a real run finds them, so the numbers are the same; only the random keywords of renamed links differ.

Per link, in keyword order:

1. `linksRead += 1`. `url = link.url.trim()`. `title`: `null` when YOURLS has `NULL` or an empty string, else its first 1,000 code points (`cutTitle`); `createLink` then cleans it with the shared rule (tags, control and format characters, whitespace), so a long or dirty title is never refused. `createdAt = parseYourlsTime(link.timestamp)`: the text read as UTC; a zero or invalid value gives `1970-01-01T00:00:00Z`, so it stays the same on every run.
2. **Already imported?** `findByKeyword(tx, keyword)` answers a link whose `url` equals `url` (the stored URL is the trimmed input, M3): skip as `already_imported`, with its clicks. The same keyword with another URL is not a match; `createLink` then refuses it as `keyword_taken`.
3. **Counts**: `rows = countClicks(keyword)`; `base = max(0, link.clicks − rows)` (`baseClicks`). When `rows > link.clicks`, the link is listed under "total raised".
4. **Create**: `links.createLink({ url, keyword, title }, { actor: owner, createdAt, clickCount: base, skipTitleFetch: true, tx, audit: false })`. `createdBy` becomes the owner's id; no title is fetched and no outbound connection is made; no `link.created` event is written.
5. **Outcomes** (`skipReasonOf`):

   | `createLink` answer | Result |
   |---|---|
   | `created` | imported |
   | `existing` (duplicates off and the normalised URL is already present) | skipped, `url_duplicate` |
   | `LinkRefusal` `url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop` | skipped with that code; never renamed |
   | `LinkRefusal` `keyword_invalid`, `keyword_reserved`, `keyword_taken` | `skip`: skipped with that code. `rename`: step 6 |
   | `title_too_long` | cannot happen (step 1 cuts first); treated as an unexpected error |
   | anything else, `problem.unavailable` ("no free keyword") included | an unexpected error: the batch is rolled back (below) |

6. **Rename** (only with `--on-conflict rename`): first `findByUrl(tx, url)`; an entry with `createdBy` equal to the owner's id and `createdAt` equal to `createdAt` is the renamed result of an earlier run, so the link is skipped as `already_imported`. Otherwise `createLink` is called again with `keyword` absent, so links draws a random keyword of `KEYWORD_LENGTH` characters ([ADR 0018](../adr/0018-random-generated-keywords.md)); `created` is imported and listed as `old -> new` with `linksRenamed += 1`; `existing` is `url_duplicate`; a URL refusal is that code.
7. A skipped link imports none of its clicks; its `link.clicks` is added to "clicks of skipped links".
8. An imported link's clicks follow (issue 7). Until issue 7 merges, every click line of the report shows 0 and the stored total is `base` only.

Imported keywords keep their YOURLS values, case, hyphens and sequential values included. Two YOURLS links whose URLs differ only by `#fragment` are two links; two with the same normalised URL give one `url_duplicate`, unless `ALLOW_DUPLICATE_URLS` is true.

**Progress**: after each batch, one line on stderr: `Batch {n}: {read} of {total} links read, {imported} imported, {skipped} skipped, {clicks} clicks.` (counts only).

**Failure and interruption.** An unexpected error (PostgreSQL unavailable, a constraint not mapped above, a source failure in the middle, a thrown error from links or stats) rolls back the open batch, prints `The import stopped on an error ({code}). Batches already committed are kept: run the same command again to continue.` where `{code}` is a PostgreSQL SQLSTATE, a driver code or the error class, then the report so far, and exits 1 (`errorCode` `database`, `source` or `unexpected`). An aborted `io.signal` is checked before each link and between click pages; it rolls back the open batch the same way, prints `The import was stopped. Batches already committed are kept: run the same command again to continue.` and exits 1 (`interrupted`). Committed batches stay; a re-run skips their links as `already_imported` and continues.

#### Clicks of an imported link (issue 7)

For an imported link (outcome `created`, also after a rename), still inside the batch transaction, the clicks of its **YOURLS** keyword are read page by page (`readClicks`, 1,000 at a time), so memory does not grow with the log:

- `occurredAt = parseYourlsTime(click.clickTime)` (UTC).
- **At or after the cut-off** (or always, with retention 0): an event.
  - `fields = stats.deriveClickFields(ipOrUndefined, userAgentOrUndefined, referrerOf(click.referrer))`, where an empty address or user agent is passed as `undefined`;
  - **country** (`chooseCountry`): the stored `country_code`, upper-cased, when it is two letters and not one of the placeholder codes `EU`, `AP`, `XX`, `ZZ`; otherwise `fields.country` (the bundled database applied to the stored address); otherwise `null`;
  - **referrer** (`referrerOf`): `direct` (any case) or an empty value gives `undefined`; anything else goes to `deriveClickFields`, which keeps only an `http` or `https` host and treats an address or a private name as direct (M4). A referrer cut at 200 characters by YOURLS that no longer parses gives no host;
  - `stats.recordClick(linkId, fields, { occurredAt, tx })` (dry run: counted only). `clicksEvents += 1`.
- **Before the cut-off**: `day = dayOf(occurredAt, SITE_TIMEZONE)`, counted in a map of the link. `clicksDaily += 1`.
- After the last page: `stats.recordHistoricalDays(linkId, [...days], { tx })` once (dry run: not called).
- The link's stored total ends at `base + rows`: the YOURLS counter, or the number of logged clicks when that is higher. `clicksTotalsOnly += base`.

The address, the user agent and the referrer of a click live only in the page being processed. They are never stored, logged, printed, put in an error or an audit field ([ADR 0008](../adr/0008-privacy-friendly-analytics.md)). Live clicks and imported days of the same day add up.

#### Report (`report.ts`, issues 4 and 7)

Printed on stdout when the run ends, also after a failure or an interruption:

```
YOURLS import report (dry run)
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

- `(dry run)` appears only for a dry run; `Stopped early: the numbers cover the batches committed so far.` follows the title after a failure or interruption.
- The skip reasons appear in this fixed order, each with its count, only when it is above 0: `already_imported`, `url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop`, `keyword_invalid`, `keyword_reserved`, `keyword_taken`, `url_duplicate`.
- After the table, three lists, each at most 1,000 lines and then `and {n} more`: `Skipped:` (`{keyword}  {reason}`), `Renamed:` (`{old} -> {new}`), `Total raised:` (`{keyword}  {rows} logged clicks, YOURLS counted {clicks}`).
- Lines show keywords only, never long URLs, titles or addresses. A keyword is shown through `printableKeyword`: characters outside letters, digits, `_` and `-` are written as `\u{hex}`, and the text is cut to 100 characters, so a stored keyword cannot send terminal control sequences.

#### Exit codes and audit

| Code | When |
|---|---|
| 0 | The run finished (skipped links are reported, not an error); dry runs too |
| 1 | The run stopped: preparation, owner, connection, schema, a database or source error, an unexpected error, an interruption |
| 2 | A usage error; nothing was connected |

One audit event `import.completed` per run that got past the arguments and the preparation, through `audit(event, actor, fields)` ([ADR 0013](../adr/0013-logging-and-health.md)): the actor is the owner, or `OPERATOR` when the owner was not found; the fields are `dryRun`, `status` (`completed`, `failed` or `interrupted`), `errorCode` (`owner`, `connection`, `schema`, `database`, `source`, `unexpected`, `interrupted`; only when not completed), `linksRead`, `linksImported`, `linksRenamed`, `linksSkipped`, `clicksEvents`, `clicksDaily`, `clicksOrphan` and `durationMs`. No keyword, URL, host or database name. The allow list of M1 already holds these names. Because commands log to stderr, the event appears in the operator's terminal; a `docker compose run --rm` container's log is removed with it.

#### Running the import with Compose (issue 7)

`docker compose run` has no network option, so two small override files ship with the release:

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

A run, with the password typed without echo into the shell's environment:

```sh
read -rs YOURLS_MYSQL_PASSWORD && export YOURLS_MYSQL_PASSWORD
export YOURLS_MYSQL_URL='mysql://yourls_reader@yourls-db/yourls'
YOURLS_NETWORK=yourls_default docker compose -f compose.yaml -f compose.import-network.yaml \
  run --rm -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner admin --dry-run
```

The container inherits the service's memory limit, hardening and `DATABASE_URL`; `.env` values never reach it except through the service's own list ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)). The importer takes no lock against the running server and may run while it serves.

### Contract sweep and YOURLS mapping (issue 3)

**The sweep** (`src/server/api-contract.integration.test.ts`) builds the whole application as `compose.ts` does (accounts with fake passwords, links without title fetch, stats with the fixture countries, redirect, site), on a fresh database with one user, a session, a key, two links with clicks and the setup closed (a second database with no user serves the setup cases).

- **Case table.** `CASES` holds one entry per operation, keyed `"<METHOD> <OpenAPI path>"`, each with one success request, its status and its Zod response schema (from `src/shared`), and one error request with its status. A first test fails unless the keys of `CASES` equal exactly the operations of the generated OpenAPI document, so a route added without its contract case fails the suite.
- **Each case** sends both requests with `inject` and checks them with `expectContract` (status, content type, body against the schema or the Problem schema). It also checks that both statuses are documented in the operation's `responses` in the OpenAPI document.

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
| `action=stats&filter=top&limit=&start=` | `GET /api/v1/links?sort=clicks&order=desc&pageSize=&page=` | `bottom` is `order=asc`, `last` is `sort=createdAt&order=desc`; `rand` does not exist; `limit` becomes `pageSize` (at most 100, default 25), `start` becomes `page`; the totals are the list's `summary` |
| `action=db-stats` | `GET /api/v1/stats` | `totalLinks` and `totalClicks` plus the overall series and breakdowns |
| `action=version` | `GET /healthz` | The `version` field; `db=1` has no equivalent |
| `username` and `password`, `signature`, `timestamp` and `hash` | `Authorization: Bearer sf_...` | Create a key on the Account screen; credentials in the URL are refused |
| `format=xml`, `simple`, `jsonp`, `callback` | none | JSON only |
| plugin actions | none | No plugin system ([ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)) |

A unit test in `docs-links.test.ts` (issue 6; issue 3 adds a first version of it for this file) checks that the document has a row for each of `shorturl`, `expand`, `url-stats`, `stats`, `db-stats`, `version`, `signature`, `format` and plugin actions.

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
    tmpfs: ['/tmp:size=16m']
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
    configs:
      - source: shortforge-role
        target: /docker-entrypoint-initdb.d/10-shortforge-role.sh
        mode: 0555
    read_only: true
    tmpfs: ['/tmp', '/var/run/postgresql']
    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]
    security_opt: ['no-new-privileges:true']
    pids_limit: 256
    # unchanged: image by digest, command shared_buffers=128MB, volume, mem_limit 512m, healthcheck, logging

configs:
  shortforge-role:
    content: |
      #!/bin/sh
      # Runs once, on an empty volume: the application's own role owns the database and is no superuser.
      set -eu
      psql -v ON_ERROR_STOP=1 --username "$$POSTGRES_USER" --dbname "$$POSTGRES_DB" \
        -v app_user="$$SHORTFORGE_DB_USER" -v app_password="$$SHORTFORGE_DB_PASSWORD" -v db="$$POSTGRES_DB" <<'SQL'
      CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password'
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      ALTER DATABASE :"db" OWNER TO :"app_user";
      REVOKE CONNECT, TEMPORARY ON DATABASE :"db" FROM PUBLIC;
      GRANT CONNECT, TEMPORARY ON DATABASE :"db" TO :"app_user";
      SQL
```

The script is inside the Compose file, so an installation still needs only the shipped files ([ADR 0010](../adr/0010-container-deployment-and-configuration.md)). On PostgreSQL 17 the `public` schema belongs to the database owner, so the role creates the tables and the `drizzle` schema of the migration runner ([ADR 0025](../adr/0025-migration-runner.md)); it cannot reach other databases or the server's files ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)).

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
    tmpfs: ['/tmp']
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
        - subnet: fd5f:213::/64
```

Caddy's data and configuration stay on their volumes; port `443/udp` stays published.

**`.env.example`** changes: `POSTGRES_USER=postgres` (the maintenance superuser); `SHORTFORGE_DB_USER=shortforge` and an empty `SHORTFORGE_DB_PASSWORD` (generate with `openssl rand -hex 32`); `SHORTFORGE_VERSION` set to the current release (`1.0.0` from the release pull request), with "add `@sha256:…` from the release notes to pin the exact image"; the host `DATABASE_URL` for development now uses the `postgres` superuser, because the integration tests create and drop databases; a development section (issue 2) with an empty `MARIADB_ROOT_PASSWORD` and `YOURLS_TEST_MYSQL_URL` pointing at `127.0.0.1:3306` as `root`, whose password the developer fills in.

**Dockerfile**, runtime stage, before `USER node`:

```dockerfile
# The runtime needs only node: npm, npx, yarn and corepack and their dependencies are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
```

**CI** (`ci.yml`):
- `test`: the PostgreSQL service image is `postgres:17-alpine@sha256:<the digest of compose.yaml>`; the MariaDB service of issue 2 is pinned by digest too.
- `build`: three new steps after the image build: "no package manager in the image" (`docker run --rm --entrypoint sh shortforge:ci -c '! command -v npm && ! command -v npx && ! command -v yarn && ! command -v corepack'`); "scan the image" (Anchore's `scan-action`, pinned by commit, on `shortforge:ci`, `fail-build: true`, `severity-cutoff: high`, `only-fixed: true`, configuration `.grype.yaml`, results in the job summary); the Compose cases gain `no-app-password` (`SHORTFORGE_DB_PASSWORD must be set`) and `no-version` (`SHORTFORGE_VERSION must be set`).
- `e2e`: the `.env` gains `POSTGRES_USER=postgres`, `SHORTFORGE_DB_USER`, `SHORTFORGE_DB_PASSWORD` and `SHORTFORGE_VERSION=dev` (the `compose.dev.yaml` image); after the stack is up, a step checks the roles: `docker compose exec -T db psql -U postgres -tAc "SELECT rolsuper FROM pg_roles WHERE rolname = 'shortforge'"` is `f`, the owner of `links` is `shortforge`, and `docker compose exec -T shortforge env` holds no `POSTGRES_` name.
- `.grype.yaml`: `fail-on-severity: high`, `only-fixed: true`, an empty `ignore` list. An exception added later carries a `# reason, review by YYYY-MM-DD` comment, which `deployment.test.ts` requires.

### Release check (issue 8)

```
pnpm release:check --version 1.0.0 [--image <local image>] [--out release-check]
```

`scripts/release-check.ts` uses the shipped files: `docker compose -p sf-release -f compose.yaml -f compose.caddy.yaml -f compose.release-check.yaml`, with a generated `.env` in a temporary directory (`PUBLIC_URL=http://localhost`, `SHORTFORGE_DOMAIN=http://localhost`, so Caddy serves plain HTTP on port 80 without asking for a certificate; random passwords; `SHORTFORGE_VERSION` the version under test, the image tagged locally under that name). `compose.release-check.yaml` sets `cpus: 1.0` on `shortforge`, `db` and `caddy`, and adds a `yourls-db` service (MariaDB, pinned) on the default network, which only the check uses. Phases, in order:

1. **Start** with `up -d --wait`. Read the setup token from the logs, `POST /api/v1/setup`, sign in, create a key (with `Origin: http://localhost`).
2. **Version**: `GET /healthz` answers `version` equal to `--version`; else fail.
3. **Import**: load a YOURLS database made by `generateYourlsData(1, { links: 5000, clicks: 200000, days: 400 })` into `yourls-db` (with a `SELECT`-only user), run `docker compose run --name sf-release-import -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner admin` (no `--rm`, so its exit code and `OOMKilled` can be read), sample its memory every second, and compare every number of the report with the generator's expected counts. A difference fails the check ("a test import reports correctly").
4. **Latency**: `measureLatency({ baseUrl: 'http://localhost', keywords: <1,000 imported keywords>, ratePerSecond: 50, durationSeconds: 60, maxInFlight: 20 })` through Caddy; then the request lines of the run from `docker compose logs shortforge` (302 lines with `route: null` in the run's window) give the server-side p95. `measureLatency` gains the `keywords` option (round robin; `keyword` stays for the M4 spec). Through Caddy all requests come from one address; with 1,000 keywords each link gets 3 a minute, below the cap of 10, so the clicks are recorded as in real use.
5. **Load**: five minutes of 100 redirects a second over the 1,000 keywords, one public statistics call a second, two `GET /api/v1/links` calls a second with the key, while `docker stats` is sampled every second for every container and `memory.peak` is read from each container's cgroup at the end.
6. **Verdict** (`evaluateReleaseCheck`, pure): fail when the server-side or the client-side p95 is 50 ms or more; when any container has `OOMKilled` true or a restart count above 0; when the import's exit code is not 0 or its report differs; when the sum of the peaks of `shortforge`, `db`, `caddy` and the import container exceeds 1,536 MB. The check exits 0 or 1.
7. **Results**: `release-check/result.json` (every measurement, the thresholds, the image id, the runner's CPU count and memory, the date and the commit) and `release-check/result.md` (a short table for the release notes). Then `down -v`.

**Release workflow** (`release.yml`, one job `release`, permissions `contents: write` and `packages: write`, triggered by `v*` tags):
1. The two existing checks (the tag is on `main`; the tag equals `package.json`'s version) and a third: `.env.example`'s `SHORTFORGE_VERSION` equals the version.
2. Build the image once with Buildx, `load: true`, tagged `ghcr.io/kaandroids/shortforge:<version>`.
3. `pnpm release:check --version <version>`; upload `release-check/` as an artifact.
4. Scan the image (as in CI); make an SPDX JSON SBOM with Anchore's `sbom-action` (pinned by commit).
5. Push the same image as `<version>` and, for a version without `-`, `latest`; read the pushed digest.
6. `gh release create v<version> --verify-tag` with notes generated by GitHub plus the image reference with its digest (`ghcr.io/kaandroids/shortforge:<version>@sha256:…`), the `result.md` table, and the assets `result.json`, `result.md` and `sbom.spdx.json`.

`release-check.yml` (`workflow_dispatch` on any branch) builds the image and runs steps 3 and 4 only, so a candidate can be measured before tagging. Before `v1.0.0`, the maintainer runs `pnpm release:check` on the 2 GB reference machine and attaches its `result.md` to the release with `gh release upload` ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)).

### README (issues 1, 3, 5, 6 and 7)

The README becomes the operator's guide. Its sections, in order, and the issue that writes each:

| Section | Content | Issue |
|---|---|---|
| Shortforge | What it is, the YOURLS credit (existing); status: the current release | 6 |
| Requirements | One list: a Linux machine with 2 GB of memory, Docker Engine 27 or later with IPv6 in the kernel, Docker Compose 2.24 or later, a domain for TLS. Nothing else: no PHP, no extensions, no database server | 6 |
| Quick start | Download the release's `compose.yaml`, `compose.caddy.yaml`, `Caddyfile` and `.env.example`; fill in `.env`; `docker compose -f compose.yaml -f compose.caddy.yaml up -d`; checked word for word on a clean machine in the release run | 6 (5 for the variables) |
| First-run setup | The setup token (existing) | 6 |
| Configuration | The table of the eleven variables (name, default, meaning) between `<!-- configuration:start -->` and `<!-- configuration:end -->`, then the table of the Compose-only variables (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `SHORTFORGE_DB_USER`, `SHORTFORGE_DB_PASSWORD`, `SHORTFORGE_VERSION`, `SHORTFORGE_DOMAIN`, `YOURLS_NETWORK`) and the importer's two | 6 |
| Running behind a proxy | Existing text, plus: the Caddy override trusts Caddy's IPv4 and IPv6 address; Caddy installed on the host instead (trust the Docker gateway address the application sees, shown by `/healthz`, and nothing wider); a CDN in front of Caddy (list the CDN's ranges in Caddy's `trusted_proxies`, or every visitor gets the CDN's address and its country; CDN country headers are never used); after any change, check `/healthz` | 6 (5 for IPv6) |
| Security of the deployment | The two database roles; the hardened containers and what to do if a host lacks IPv6; only listed variables reach the application; images pinned by version or digest; releases are scanned and carry an SBOM | 5 |
| Operator commands | `migrate`, `user:reset-password` (with and without `--password-stdin`), `import-yourls` (link to "Moving from YOURLS"); exit codes | 1 |
| Upgrade and rollback | Read the release notes; back up; set `SHORTFORGE_VERSION` (optionally with the digest); `docker compose pull && docker compose up -d`; roll back by restoring the backup and the previous version | 6 |
| Backup and restore | `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump`; restore: `docker compose stop shortforge`, `docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --single-transaction' < shortforge.dump`, `docker compose start shortforge`; tried once in the issue's pull request; backups hold personal data (see Privacy) | 6 |
| Using Shortforge, API, Short links and statistics, What a click stores, Abuse, Updating the country database | Existing (M3, M4); "API" links `docs/yourls-api-mapping.md` | 3 for the link |
| Rate limits | One table: API 600 a minute per key or session; calls without credentials 120 a minute per address; link creation 60 a minute per user; sign-in limits; setup 10 per 15 minutes; recorded clicks 10 a minute per address and link; all in memory, reset by a restart | 6 |
| Privacy and GDPR | See below | 6 |
| Moving from YOURLS | See below | 7 (6 writes the heading and a one-line placeholder) |
| Development, Documentation, Licence | Existing; development adds the MariaDB profile (issue 2) | 6 |

**Privacy and GDPR** states:
- what is stored and for how long: click events (time, country, referrer host, browser and system family, device type) for `CLICK_RETENTION_DAYS` days, then deleted within a day; daily counts for as long as the link exists; users (username, password hash, last sign-in), sessions until they expire, API keys until revoked; the long URLs and titles users enter; container logs, with usernames in audit events, until Docker's size rotation drops them (3 files of 10 MB per service, which on a quiet site can mean months);
- that no address is stored; the visitor's address is looked up in the bundled DB-IP file in memory and dropped; operators name this country lookup in their own privacy notice, with a sample sentence;
- that a referrer host is coarse but can still identify: a host such as `intranet.small-company.example` or a personal site tells who clicked, so click events are treated as personal data for their retention period;
- erasing a user: delete the user on the Users screen (sessions and keys go with it, links stay without an owner); log lines rotate out by themselves, or recreate the container (`docker compose up -d --force-recreate shortforge`) to drop its logs at once; failed sign-ins carry no username;
- backups: they hold the same data and follow the operator's own retention, so an erased user and expired click events remain in older backups until those expire; keep backups no longer than `CLICK_RETENTION_DAYS`, or delete older ones;
- after an import from YOURLS: the old database still holds addresses, full user agents and referrers; delete it, and its backups, once the switch is done.

**Moving from YOURLS** (issue 7), steps:
1. *Before*: YOURLS 1.8 or later (1.9 and 1.10 are supported); run Shortforge once and create the owner user; back up both databases.
2. *Reaching the YOURLS database*: a database in Docker on the same machine (`compose.import-network.yaml` with `YOURLS_NETWORK`, found with `docker network ls`); a database on this host (`compose.import.yaml`, host `host.docker.internal`, MySQL listening on the Docker bridge); a remote database through an SSH tunnel bound to the Docker bridge address (`ssh -L 172.17.0.1:3307:127.0.0.1:3306 yourls-host`, with `compose.import.yaml` and port 3307); a remote database without a tunnel only with `?ssl=verify`. Create a reader with `SELECT` on `yourls_url` and `yourls_log` only (`CREATE USER` and two `GRANT SELECT` statements, the password typed by the operator).
3. *Passing the connection*: `YOURLS_MYSQL_URL` and `YOURLS_MYSQL_PASSWORD` exported in the shell and passed with `-e NAME` (no value on the command line), so neither appears in the process list or the shell history; a password inside the URL works with a warning.
4. *Dry run, then the real run*: reading the report and its lists; `--on-conflict rename` and its `old -> new` lines; `url_duplicate` and `ALLOW_DUPLICATE_URLS` (turn it on before importing to keep every keyword of a repeated URL; it can be turned off afterwards); links that differ only by `#fragment` are distinct; `url_scheme` links (`ftp:`, `mailto:`) are not imported on purpose; `short_url_loop` (a long URL on the Shortforge domain); an interrupted run is resumed by running the same command.
5. *API calls*: link to `docs/yourls-api-mapping.md`.
6. *Bundled YOURLS plugins*: "Allow Hyphens in Short URLs" (hyphens and underscores are always allowed); "Random ShortURLs" (a link without a keyword always gets a random one of `KEYWORD_LENGTH`, default 6); "Sample Admin Page", "Sample Plugin", "YOURLS Toolbar" and "Random Backgrounds" have no equivalent and their options are not imported; third-party plugins do not work ([ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)).
7. *After*: point the short domain to Shortforge; imported keywords keep their values, so their short URLs work; renamed keywords break their old short URLs (listed in the report); `/abc+` still shows statistics; redirects are 302, not 301; clicks older than `CLICK_RETENTION_DAYS` are daily counts only; what is not imported (users, passwords, signatures, options, plugin data, link creator addresses, visitor addresses, full user agents and referrers, skipped links and their clicks, orphan clicks); delete the YOURLS database and its backups (see Privacy).

### Logs and strings

| Line | Level | Fields | Written by |
|---|---|---|---|
| `process.crashed` | `fatal` | `err` | crash handlers (issue 1) |
| `import.completed` | `info` (audit) | the counts above | importer (issues 4, 7) |
| `user.password_reset` | `info` (audit) | as M2 | `resetPassword` (unchanged) |
| `migrations.applied` | `info` | as M1 | step 2 (unchanged) |

Command output that is not a log line (the report, progress, messages, prompts) comes from the catalogue too: new namespaces `cli.*`, `commands.*` and `importer.*`, with the texts quoted in this document. No new text reaches the admin app.

### Screens

None. No screen is added or changed in M5.

## Data

**PostgreSQL schema.** No migration in M5: the importer owns no table, and the commands, the contract sweep and the release work change no schema. The journal ends at `0004_click_stats`.

**Database roles** (issue 5). Not a migration but the volume's first initialisation: the PostgreSQL image runs `/docker-entrypoint-initdb.d/10-shortforge-role.sh` once, when the volume is empty, after creating `POSTGRES_USER` and `POSTGRES_DB`. The order on a new installation is: the superuser and the database (the image), the application role and the ownership (the script), then the first start of `shortforge`, whose migrations create every table owned by the application role. No release exists, so no installation is moved; development and CI volumes made before issue 5 are recreated with `docker compose down -v`.

**Read from YOURLS** (issues 2, 4 and 7; YOURLS 1.8 to 1.10 schema, tables `<prefix>url` and `<prefix>log`):

| YOURLS column | Type in YOURLS | Shortforge | Mapping |
|---|---|---|---|
| `url.keyword` | `varchar(100)`, `utf8mb4_bin`, primary key | `links.keyword` | As is; refused keywords skipped or renamed |
| `url.url` | `text`, `utf8mb4_bin` | `links.url` | Trimmed; the link rules decide |
| `url.title` | `text`, may be `NULL` | `links.title` | First 1,000 code points, cleaned by links; empty means none |
| `url.timestamp` | `timestamp` | `links.created_at` | Text in the server's default zone, read as UTC; zero gives 1970-01-01 |
| `url.clicks` | `int unsigned` | `links.click_count` | `max(clicks, logged clicks)` |
| `url.ip` | `varchar(41)` | nothing | Not read |
| `log.click_id` | `int`, primary key | nothing | Page order only |
| `log.click_time` | `datetime` | `click_events.occurred_at` or a `click_daily` day | UTC; before the cut-off, a day in `SITE_TIMEZONE`; zero or pre-1970: not a click |
| `log.shorturl` | `varchar(100) BINARY` | which link | Exact match with `url.keyword`; none: orphan |
| `log.referrer` | `varchar(200)` | `referrer_host` | `direct` or empty: none; else the host by `deriveClickFields` |
| `log.user_agent` | `varchar(255)` | `browser`, `os`, `device` | In memory only |
| `log.ip_address` | `varchar(41)` | `country` when the log has none | In memory only |
| `log.country_code` | `char(2)` | `country` | Two letters, not `EU`, `AP`, `XX`, `ZZ`: kept upper-case; else derived; else none |
| `options.*` | — | nothing | The table is not read |

**Resulting consistency.** `links.click_count` equals the YOURLS counter, or the number of logged clicks when that is higher ("total raised"). The sum of `click_daily.count` of a link is at most its `click_count`; the difference is the "clicks only in link totals", which have no day. Writes go only through `createLink`, `recordClick` and `recordHistoricalDays`; there is no direct SQL on `links`, `click_events` or `click_daily`.

**Personal data.** The importer stores none: the address, user agent and referrer of each click are in memory for one page; the creator address of each link is not read.

## Error handling and edge cases

| Cause | Result |
|---|---|
| Missing or invalid argument, password twice, unknown flag | exit 2, one message naming the argument; nothing connected |
| Configuration invalid, PostgreSQL unreachable, migration failure (any command) | M1's message, exit 1 |
| Unknown owner | `No Shortforge user is named …`, exit 1, audit `failed` with `owner` |
| Connection refused, wrong password, unknown database, TLS failure, 10-second timeout | `Could not connect to the YOURLS database ({code}).`, exit 1, audit `connection` |
| Table or column missing (wrong prefix; YOURLS before 1.5 has no `title`) | names the table or column, exit 1, audit `schema` |
| User without `SELECT` on a table | the table is reported missing (`information_schema` hides it), exit 1 |
| A link refused by the rules | skipped with its code, exit 0 |
| PostgreSQL error or source error mid-run | open batch rolled back, report so far, exit 1, audit `database` or `source`; a re-run continues |
| `SIGINT` or `SIGTERM` | open batch rolled back, report so far, exit 1, audit `interrupted`; a second signal exits 130 at once |
| `reset-password` without a terminal and without `--password-stdin` | exit 2 |
| Uncaught error in any command | `process.crashed` through the serializer, exit 1 |
| Image scan finds a high or critical vulnerability with a fix | CI `build` fails; fix by updating, or record an exception with reason and date |
| Release check over 50 ms p95, out of memory, restart, peak sum over 1,536 MB, wrong import report | the release publishes nothing |

**Edge cases.**
- **Case.** `abc` and `ABC` are two links, each with its own clicks; a log row `Abc` with no such link is an orphan.
- **Trailing spaces.** The source collation ignores them; the binary term of the queries keeps `abc ` out of `abc`'s clicks. A YOURLS keyword with a space is `keyword_invalid` here.
- **Long keywords.** Up to 100 characters on both sides; YOURLS cannot store more.
- **Zero dates.** A link with timestamp `0000-00-00 00:00:00` gets `1970-01-01T00:00:00Z`, the same on every run, so a renamed link is still recognised. A click with a zero time is no click: it is not an event or a day, it is not in `rows`, and when the counter is at least the number of log rows the total still includes it through `base`.
- **Server time zone.** Link times are read with the YOURLS server's default zone, as YOURLS wrote them. If that zone was changed after the links were made, their times shift by the difference; click times (`DATETIME`) never shift. A daylight-saving gap of the server zone can have moved a link time by one hour when YOURLS wrote it; that cannot be undone.
- **Clicks in the future** (a wrong YOURLS clock) are events with their stored time.
- **Same URL, several keywords.** With duplicates off, the first keyword in binary order is imported and the others are `url_duplicate`; with `ALLOW_DUPLICATE_URLS=true` all are imported.
- **A long URL on the Shortforge domain** (for example a YOURLS link to another short URL of the same domain) is `short_url_loop`.
- **Rename and the owner.** A re-run recognises a renamed link by owner and creation time. If the owner user was deleted between runs (its links lose their owner), or two YOURLS links with the same URL and the same second both needed renaming with duplicates allowed, a re-run can create a second copy or skip the second link.
- **A re-run with another owner** skips every link already imported (the keyword and URL match) and attributes only new ones to the new owner.
- **Running beside the server.** The importer's batch holds the advisory lock of each URL it creates until the batch commits; a user creating the same URL in that moment waits, and after 5 seconds gets the 503 of the statement timeout. Imports run before the domain is switched, so this is rare; the README says to import before announcing the switch.
- **A link with hundreds of thousands of clicks** makes its batch take minutes (three statements per event); the progress line appears after the batch. Events older than the retention period cost one row per day instead.
- **Retention after the import.** Imported events older than the retention period never exist; those inside it are deleted by the daily task like live ones.
- **Dry run.** It holds one transaction for the whole run and creates rows it rolls back, so link ids are consumed; renamed keywords in its report differ from the real run's.
- **YOURLS sample links** (`ozh`, `yourlsorg`, `ozhblog` of a stock installation) are imported like any other link.
- **Terminal output.** Keywords and usernames in messages are shown as printable characters only.
- **Hardening.** If a host kernel has no IPv6, creating the `proxy` network fails with a clear Docker error; the README says which lines to remove.

## Testing approach

The levels are those of M1 to M4: unit (Vitest, no database), integration (Vitest on a real PostgreSQL, `*.integration.test.ts`, a fresh database per file; for the importer also a fresh MariaDB database per file), contract (`expectContract`), and end to end (Playwright on the image). M5 adds no screen, so it adds no browser flow; every existing flow runs on the hardened stack of issue 5. No test reaches the internet: YOURLS links point at `.test` and `.invalid` hosts, the importer tests run under the outbound-connection guard, and the fixture country file of M4 is used.

**Test seams.**
- `runImportCommand(argv, io, prepare)`: tests pass a captured `io` (`stdout`, `stderr` as string buffers, `env`, an `AbortController`'s signal) and a `prepare` that answers `ImportDeps` for the test database, with `now` fixed and, where a failure is forced, a `stats` wrapper that throws on the n-th `recordClick` or an `openSource` that fails.
- **YOURLS fixture** (`src/server/test/yourls.ts`): `YOURLS_DDL(prefix)` is the three `CREATE TABLE` statements of YOURLS 1.10 (`url`, `log`, `options`: the column names, types and collations of YOURLS's `includes/functions-install.php`, written out as schema facts). `createYourlsFixture({ prefix, links, clicks, omitColumn? })` creates a database `yourls_t_<random>` and a user `ro_<random>` with `SELECT` on `url` and `log` only, inserts the rows, and answers `{ url, password, drop }` (the URL holds no password). `skipWithoutMysql` mirrors `skipWithoutDatabase`: the tests skip locally without `YOURLS_TEST_MYSQL_URL` and fail in CI without it. `STANDARD_FIXTURE` holds one row for every case below. `generateYourlsData(seed, sizes)` is deterministic and answers the rows with the report numbers they must give (issue 8).
- **CI**: the `test` job gets a `mariadb:10.11` service (pinned by digest, health check `healthcheck.sh --connect --innodb_initialized`), whose throwaway root password comes from the job's `env` like the PostgreSQL one; `YOURLS_TEST_MYSQL_URL` points at `127.0.0.1:3306` as `root` with that password. No other job has the service. Locally: `docker compose -f compose.yaml -f compose.dev.yaml --profile importer up -d mariadb`.

**`STANDARD_FIXTURE`** (prefix `yourls_`, `PUBLIC_URL` `https://sho.rt`, retention 180, `SITE_TIMEZONE` `Europe/Berlin`, clock fixed at `2026-12-17T12:00:00Z`): `abc` (counter 10, 7 log rows, some before and after the cut-off) and `ABC` (counter 3, 5 rows: total raised); `hello-world`; `4f` (sequential); `frag1` and `frag2` (`https://example.test/p#a`, `…#b`); `dup1` and `dup2` (the same URL); `ftp1` (`ftp://example.test/f`); `mail` (`mailto:a@example.test`); `inv` (`http:///x`); `long` (a URL of 2,100 characters); `loop` (`https://sho.rt/x`); `admin` (reserved); `bad.kw` (invalid character); `taken` (a Shortforge link `taken` of another user, with another URL, exists before the run); `notitle` (empty title) and `bigtitle` (5,000 characters with tags); `zero` (zero timestamp); log rows for `xyz` and `Abc` (orphans), one row of `abc` with a zero `click_time`, one row `abc ` (trailing space); clicks with `country_code` `DE`, `''`, `eu`, `XX`; referrers `direct`, `''`, `https://news.example.test/a?b=1`, `http://192.168.1.1/`, a 200-character cut URL; user agents of Firefox on Windows, Safari on iOS and a crawler; addresses in the fixture country file's networks (`81.2.69.10` GB, `2001:218::1` JP) and outside it.

| Issue | Unit | Integration (PostgreSQL, and MariaDB for the importer) | Contract and end to end |
|---|---|---|---|
| 1 Operator commands | `runCli` for every row of its table (fakes count calls; unknown and extra arguments give the usage on stderr and 2; `help` on stdout and 0); `parseResetArgs` (no name, two names, an unknown flag: 2); `readHiddenTwice` with a fake terminal (mismatch 1, Ctrl-C 1, nothing echoed); `readPasswordLine` (`\r\n` stripped, 4 KiB + 1 refused, an empty line passed on to the rule); `prepareCommand` runs exactly `COMMAND_STEPS` (spies on the step functions; no setup token, no `createApp`, no scheduler, no listen) and logs to the given stderr stream; crash handlers: a thrown `pg` error, a `mysql2`-like error (`sqlMessage` with a user and host) and a system error (`connect ECONNREFUSED 10.0.0.5:3306`) are logged without their message, then exit code 1 | `migrate` on an empty database prints the five tags, a second run prints `Nothing to apply`, both exit 0, and an unknown applied migration exits 1; `user:reset-password` with `--password-stdin` changes the hash, deletes the user's sessions, keeps the keys, writes `user.password_reset` with actor `operator`, prints the success line and exits 0; an unknown user exits 1 before reading the password; an 11-character password exits 1 with the rule text and leaves the hash; `import-yourls` hands every argument after its name, unchanged, and the `io` to `runImportCommand` (a fake) and returns its code | CI `e2e` job, after the stack is up: `docker compose run --rm -T shortforge migrate` prints `Nothing to apply` and exits 0; `docker compose run --rm -T shortforge import-yourls` exits 2; `docker compose run --rm -T shortforge nope` exits 2 |
| 2 Command shell and reader | `parseImportArgs` for every flag, default, `=` form, repeated flag and each message of the usage table (exit 2); `--prefix ""` accepted, 65 characters refused; `--batch-size` `0`, `1001`, `1e2`, ` 5` refused; `parseSourceUrl` for every rule; a password in the URL gives the warning; a password in both places is 2; for every case, stdout, stderr and thrown texts hold none of the user, host, password or database name of the input (scan of the captured output) | Against the fixture: the reader connects with the `SELECT`-only user; inside the source transaction an `INSERT` fails (a test-only raw query on the same connection); MariaDB's general query log for the run holds only `SELECT`, `SET SESSION TRANSACTION READ ONLY` and `START TRANSACTION`; a fixture without `title` exits 1 naming the column; a wrong prefix exits 1 naming the table; a wrong password exits 1 with `ER_ACCESS_DENIED_ERROR` and no user or host in any output; a closed port exits 1 with `ECONNREFUSED`; `readLinks` answers `ABC` before `abc` with a page boundary between them; `readClicks` of a link with 2,500 clicks answers 1,000, 1,000 and 500 and ignores `abc `; the command at this stage prints the counts it found and writes nothing to PostgreSQL (row counts unchanged) | — |
| 3 Contract sweep | — | The sweep as described: the case table equals the OpenAPI operations; every success and error case passes `expectContract` and is documented; the absence tests; no address field in any schema or body; the replacements | It is the contract suite |
| 4 Link import | `baseClicks` (counter above, equal to and below the rows); `cutTitle` at 999, 1,000 and 1,001 code points with surrogate pairs; `parseYourlsTime` (valid, zero, `1969-12-31 23:59:59`); `skipReasonOf` for every code and `existing`; `formatReport` (the example above, the dry-run title, the early-stop line, reasons in order and only above 0); the 1,000-line cap with `and 1 more`; `printableKeyword` with an escape sequence | A full import of `STANDARD_FIXTURE` with `skip`: every reason counted, `abc` and `ABC` two links, `hello-world` and `4f` kept, `frag1` and `frag2` both imported, `dup2` `url_duplicate` (and both imported with `ALLOW_DUPLICATE_URLS=true`), `created_at` equal to the UTC timestamps, `zero` at 1970, titles kept, cut and cleaned, an empty title `null`, no outbound connection (guard), `created_by` the owner; with `rename`: `taken`, `admin` and `bad.kw` renamed to 6-character keywords and listed, `ftp1` still skipped; a second run with `skip` and with `rename` imports nothing and changes no row (a snapshot of `links`, `click_events` and `click_daily` before and after); a failure forced in batch 2 (batch size 3) leaves batch 1, prints the report and the stop message, exits 1, and a re-run ends with the same rows as an uninterrupted run; an aborted signal does the same with `interrupted`; `--dry-run` changes no row and prints the same numbers as the real run that follows; exactly one `import.completed` line per run (real, dry, failed) with only the allowed fields and the owner as actor, and no `link.created` line; exit 0 with skips | — |
| 5 Deployment hardening | `deployment.test.ts` (reads the Compose files with `yaml`): every service has `read_only`, `cap_drop: [ALL]`, `no-new-privileges` and a `pids_limit`; only `db` and `caddy` add capabilities, and only those named; `shortforge` has no `env_file` and its environment keys equal `VARIABLE_NAMES` plus `DATABASE_URL` and `NODE_OPTIONS`; the image needs `SHORTFORGE_VERSION`; `DATABASE_URL` uses `SHORTFORGE_DB_USER`; the `proxy` network has IPv6 and `TRUST_PROXY` names both Caddy addresses; every image of the Compose files and of `ci.yml`'s services is pinned by digest and the PostgreSQL digests are equal; every `.grype.yaml` exception has a reason and a date | — | CI `build`: no package manager in the image, the scan, the new Compose cases; CI `e2e`: every existing browser flow on the hardened stack with the application role, plus the role, owner and environment checks |
| 6 README | `readme.test.ts`: the names in the configuration table equal `VARIABLE_NAMES`; every name of `VARIABLE_NAMES` appears in `.env.example`; every `${NAME` of the shipped Compose files appears in the Compose-only table; `docs-links.test.ts`: every relative link and `#anchor` of `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/*.md`, `docs/architecture/*.md` and `docs/adr/*.md` resolves, and the README links the mapping document and the "Moving from YOURLS" section | — | The quick start on a clean machine and one backup and restore, run by hand and noted in the pull request |
| 7 Click import | `chooseCountry` (`DE`, `de`, `''`, `EU`, `XX`, `1A`, with and without a derived country); `referrerOf` (`direct`, `DIRECT`, `''`, a URL); day cutting with `dayOf` for clicks at 22:59:59 and 23:00:00 UTC in `Europe/Berlin` (winter), 23:59:59 and 00:00:00 UTC in `UTC`, and 04:59:59 and 05:00:00 UTC in `America/New_York` (winter); the cut-off with retention 180 and 0; `formatReport` with the click lines | `STANDARD_FIXTURE`: clicks after the cut-off are events with only the five coarse fields (Firefox, Windows, desktop; the crawler as `bot`; `DE` kept; `eu` and `''` derived from the address or `null`; `direct` and the private referrer as none; `news.example.test` as host); clicks before it exist only in `click_daily`, on the right day; `click_count` of each link equals the counter (`ABC` raised to 5); the sum of `click_daily.count` per link is at most `click_count`; every report line equals the fixture's counts, orphans 2; skipped links import no click; retention 0 makes every click an event; a re-run adds no click; the privacy scan (`expectNoTrace`) of every table, every captured log line, stdout and stderr finds none of the fixture addresses, user agents or referrer paths; `readme.test.ts` gains the section's links | No browser flow: no screen changes (the release check imports through the image) |
| 8 Release checks | `evaluateReleaseCheck`: a passing sample; a p95 of 50.0 ms fails; an `OOMKilled` container fails; a restart fails; a peak sum of 1,537 MB fails; a report that differs fails; `measureLatency` with `keywords` cycles them; the summary table format | — | `release-check.yml` run on the candidate before tagging; the release job itself on `v1.0.0`; the maintainer's run on the reference machine |

**Rehearsal with a stock YOURLS** (before `v1.0.0`, by hand, results attached to the release): the official `yourls` image with `mysql:8.4`, installed through its install page, a few links created through its API (the sample links included), clicked through its redirects with several user agents and referrers; then a dry run and a real run of `shortforge import-yourls` from the release candidate through `compose.import-network.yaml`, and a comparison of the report, the imported links and their click totals with the YOURLS admin. This confirms the reader on a stock schema and on MySQL, which CI's MariaDB fixture approximates (see open question 2).

### Build order

| # | Issue | Depends on | Pairs with | Delivers |
|---|---|---|---|---|
| 1 | #26 Operator commands | M4 | 3 | `run-cli.ts`, `commands/`, `prepareCommand`, crash handlers, serializer cases, README "Operator commands", e2e smoke steps |
| 2 | #59 Command shell and reader | 1 | 5 | `importer/` with `args.ts`, `source-url.ts`, `source.ts`, the shell of `run.ts`; `createImportDeps`; `mysql2`; lint rules; `test/yourls.ts`; CI MariaDB service; dev `mariadb` profile |
| 3 | #32 Contract sweep and mapping | M4 | 1 | `api-contract.integration.test.ts`, `yourls-absence.integration.test.ts`, `docs/yourls-api-mapping.md`, README link |
| 4 | #60 Link import | 2 | 6 | Batches, links, rename, dry run, report, progress, audit, failure and signal handling |
| 5 | Deployment hardening | M4 | 2 | `compose.yaml`, `compose.caddy.yaml`, `.env.example`, Dockerfile, `.grype.yaml`, CI changes, `deployment.test.ts`, README "Security of the deployment", infrastructure document |
| 6 | #27 README | 1, 5 | 4 | The README sections of issue 6, `VARIABLE_NAMES`, `readme.test.ts`, `docs-links.test.ts` |
| 7 | #61 Click import and "Moving from YOURLS" | 3, 4, 6 | — | Click mapping, orphans, the click lines, `compose.import*.yaml`, the README section |
| 8 | #29 Release checks | 5, 6, 7 | — | `release-check.ts` and its parts, `compose.release-check.yaml`, `latency.ts` keywords, `release.yml`, `release-check.yml`, infrastructure "Release" steps |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The pairs, in order, are (1, 3), (2, 5) and (4, 6); 7 and 8 run alone:
- In (1, 3), issue 1 works in `cli.ts`, `run-cli.ts`, `commands/` and `operations/`; issue 3 adds test files and one document. Both add one README line; the second to merge rebases.
- In (2, 5), issue 2 adds the `test` job's MariaDB service and the `importer` profile of `compose.dev.yaml`; issue 5 changes `compose.yaml`, `compose.caddy.yaml`, the Dockerfile and the `build` and `e2e` jobs. Both touch `ci.yml` (different jobs) and `.env.example` (different sections); the second to merge rebases.
- In (4, 6), issue 4 stays in `importer/`; issue 6 in the README, `config.ts` and two tests. Issue 6 writes the "Moving from YOURLS" heading with a placeholder that issue 7 fills.
- After 8, the release pull request sets `1.0.0` in `package.json` and `.env.example`; the maintainer reviews the milestone, runs the release check on the reference machine and the stock YOURLS rehearsal, and pushes `v1.0.0`.

## Decisions

1. **The importer is a module behind one function.** `runImportCommand(argv, io, prepare)` parses its arguments before anything is connected, gets its dependencies from `prepare` (startup steps 1 to 3 and the same `createLinks` and `createStats` composition as the server), and returns 0, 1 or 2; it never throws or exits ([ADR 0016](../adr/0016-yourls-importer.md), [ADR 0002](../adr/0002-single-application-and-database.md)).
2. **Operator commands run steps 1 to 3 and log to stderr.** `prepareCommand` shares the first three startup steps with `serve` and never starts the listener, the setup token or the scheduler; commands keep stdout for their result, so a report can be piped. The server still logs to stdout ([ADR 0010](../adr/0010-container-deployment-and-configuration.md), [ADR 0013](../adr/0013-logging-and-health.md)).
3. **Passwords never on a command line.** `user:reset-password` prompts twice without echo or reads one line from stdin; the importer takes its password from `YOURLS_MYSQL_PASSWORD`, accepts one in the URL with a warning, and refuses both at once ([ADR 0012](../adr/0012-validation-errors-and-security-baseline.md)).
4. **Nothing of the source connection is printed.** Messages use fixed texts and error codes; source errors never reach the logger; the `err` serializer drops the message of MySQL and system errors too ([ADR 0013](../adr/0013-logging-and-health.md)).
5. **One read-only snapshot, the server's own time zone.** A read-only session and one consistent-snapshot transaction; the session time zone is left at the server default, because YOURLS wrote its `TIMESTAMP` values through it; all times are then read as UTC ([ADR 0016](../adr/0016-yourls-importer.md)).
6. **Exact keyword matching on an index.** `=` under the `utf8mb4_bin` collation finds the rows by index, a binary cast makes the match exact (case and trailing spaces); key-set paging by keyword and by `click_id`, 1,000 clicks a page, so memory stays flat ([ADR 0016](../adr/0016-yourls-importer.md)).
7. **Batches are the unit of resumption; the dry run is one rolled-back transaction.** Real runs commit each batch; a re-run skips what is there by keyword and URL (and, for renamed links, by owner and creation time). The dry run creates links in one outer transaction with a savepoint per batch and rolls it back, so its numbers equal a real run's ([ADR 0004](../adr/0004-data-model-integrity.md)).
8. **All rules through `createLink`, all clicks through stats.** The importer copies no link rule and writes no statistics table; refusal codes become skip reasons; titles are cut to 1,000 code points first so they are never refused ([ADR 0004](../adr/0004-data-model-integrity.md), [ADR 0008](../adr/0008-privacy-friendly-analytics.md)).
9. **Country and referrer of a YOURLS click.** The stored two-letter code wins unless it is a placeholder (`EU`, `AP`, `XX`, `ZZ`); `direct` and empty referrers are none; the rest goes through the live derivation ([ADR 0008](../adr/0008-privacy-friendly-analytics.md), [ADR 0021](../adr/0021-libraries-for-user-agents-and-geolocation.md)).
10. **Unknown times are fixed values.** A zero link time becomes 1970-01-01 UTC, so it is the same on every run; a zero click time is not a click.
11. **Interruption keeps the 0/1/2 contract.** The first signal rolls back the open batch and exits 1 with the report; a second one exits 130 at once.
12. **Compose overrides for reaching YOURLS.** `docker compose run` has no network option, so `compose.import.yaml` (host gateway) and `compose.import-network.yaml` (an external network) ship with the release; the credentials pass only with `-e NAME` ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md)).
13. **A contract sweep tied to the OpenAPI document.** One case table keyed by operation must equal the document's operations, with one success and one error each, both documented; absence and privacy checks run over the same set ([ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md), [ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)).
14. **One mapping document.** `docs/yourls-api-mapping.md` is the only copy of the YOURLS mapping; the README and, in M6, the API reference page link to it.
15. **Least privilege in Compose.** A non-superuser owner role created by an init script inside `compose.yaml`; an explicit variable list per service; read-only, capability-free containers with process limits; IPv6 on the Caddy network; a required `SHORTFORGE_VERSION` ([ADR 0029](../adr/0029-least-privilege-compose-deployment.md), new with this design).
16. **Scan on every pull request, SBOM and check on every release.** Grype in CI's `build` job; the release builds once, checks latency, memory and an import on the Compose limits, scans, makes an SPDX SBOM with Syft, pushes that image and publishes the results with the release; no package manager in the runtime image ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md), new with this design; [ADR 0024](../adr/0024-ci-checks.md), [ADR 0022](../adr/0022-infrastructure-and-releases.md)).
17. **The memory verdict.** No container killed or restarted, and the peaks of all containers, the importer included, at most 1,536 MB, leaving 512 MB of a 2 GB machine to the system; latency p95 under 50 ms at the server and through Caddy ([ADR 0010](../adr/0010-container-deployment-and-configuration.md), [ADR 0028](../adr/0028-bounded-click-writer-and-lookup-time-limit.md)).
18. **The README is checked by tests.** The configuration table, `.env.example` and the Compose variables are compared with the schema, and every documentation link and anchor must resolve.

## Open questions

1. **Split the deployment hardening out of #29.** #29 was sized for the release measurements; the review findings add the database role, the explicit environment, the container hardening, IPv6, the pinned version, the digest pins, the npm removal and the image scan, which change the files the README documents and the release check measures. Options:
   - (a) Open a new issue "Deployment hardening: database role, container limits, IPv6, pinned version, image scan and SBOM" in M5, built as issue 5 above, before the README, so the README describes the final deployment and the release check measures it.
   - (b) Keep everything in #29: the README (#27) is written first for the current Compose files and #29 then changes them and rewrites the affected README parts.
   - (c) Put the hardening into #27, which already edits the deployment's documentation.

   Recommendation: (a). Each pull request stays reviewable, the README is written once against the final files, and the release check of #29 runs last on what ships. The design is written for (a); with (b), issue 5's work and tests move into #29 and the build order becomes 1 and 3, 2, 4, 6, 7, 8.

2. **MySQL in CI besides MariaDB.** The importer's integration tests run on one MariaDB 10.11 service, as decided when the importer was planned. The stock YOURLS rehearsal and the official `yourls` image use MySQL, where the default authentication (`caching_sha2_password`, which `mysql2` must complete without TLS by fetching the server's key), `information_schema` key names and collation defaults differ. Options:
   - (a) MariaDB 10.11 only, and rely on the hand-run rehearsal for MySQL.
   - (b) Add a pinned `mysql:8.4` service to the `test` job and run the importer's integration tests against both (`describe.each` over the configured engines), with a second test URL variable.
   - (c) MySQL 8.4 only.

   Recommendation: (b). It costs about 20 seconds of CI and one more service, and it catches on every pull request what the rehearsal would otherwise find only before the release; MariaDB stays covered because many YOURLS installations run on it.
