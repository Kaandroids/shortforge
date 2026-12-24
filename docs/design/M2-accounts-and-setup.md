---
milestone: M2
status: accepted
date: 2026-12-11
---
# Accounts and setup: technical design

## Scope

M2 lets an operator complete the token-protected first-run setup, sign in, and manage users and API keys inside the admin shell ([ADR 0019](../adr/0019-build-order.md)). It builds on the M1 foundation described in [M1-foundation.md](M1-foundation.md) and uses its interfaces unchanged unless this document says otherwise: the route rules and `registerFeature`, `config.auth` and `config.limit`, `identify` and `requireAuth`, the Problem helpers, `PUBLIC_ROUTES`, `audit()`, the settings registry, the migration runner, the request log and the security headers.

It covers eleven issues. They are numbered here in dependency order, and the rest of the document refers to them as "issue 1" to "issue 11":

1. **#17 Users, password hashing and user functions.**
2. **#31 Real authentication, session-only enforcement and Origin check.** The framework part is built first, against the test authenticator (decision 2).
3. **#18 Sessions, sign-in, sign-out, Origin check and authenticate().**
4. **#34 Login rate limits.**
5. **#19 Admin shell: layout, navigation, user menu, routing.** It also delivers `GET /api/v1/site` and `getSiteName`, which the shell needs.
6. **#20 First-run setup.**
7. **#36 API keys: create, list, revoke, bearer authentication and the key restriction.**
8. **#35 Login screen.**
9. **#25 About screen, About endpoint and site name.**
10. **#37 User management endpoints and users screen.**
11. **#38 Own password change and account screen.**

**Out of scope** (later milestones):
- the scheduler that calls `purgeExpiredSessions()` every day (M4); M2 exports the function and tests it;
- the operator command `shortforge user:reset-password` (M5); M2 exports `resetPassword` and tests it;
- the `links` tables, including `links.created_by` with `ON DELETE SET NULL` (M3); the user-deletion test covers sessions and keys now, and M3 adds the link part;
- every link screen (M3). In M2 the Links and Tools navigation entries open placeholder pages (decision 13);
- the geolocation database entry on the About screen (M4, with statistics), the API reference page and the manual theme switch (M6);
- the README sections on rate limits, backup and privacy (M5).

**Screens.** M2 adds or changes six screens, each with a mockup in [`M2-screens/`](M2-screens/): the admin shell, Login, First-run setup, Users, Account and About (see "Screens" under Interfaces).

## Modules and responsibilities

The layout follows [ADR 0002](../adr/0002-single-application-and-database.md) and the M1 import rules. New and changed files only:

```
drizzle/
  0001_users_sessions.sql           issue 1: users, sessions
  0002_api_keys.sql                 issue 7: api_keys
scripts/
  third-party.ts                    issue 9: writes dist/third-party.json at image build
Dockerfile                          issue 9: COPY scripts into the build stage, then generate third-party.json
src/server/
  cli.ts                            builds accounts, the site feature and the setup gate; passes them to serve and buildApp
  app.ts                            AppOptions gains setupRequired; registers the setup redirect
  admin-static.ts                   exports isShellPath (used by the setup redirect); otherwise unchanged
  accounts/                         new module; owns users, sessions, api_keys
    index.ts                        public exports (below)
    schema.ts                       Drizzle tables users, sessions, api_keys
    passwords.ts                    Passwords: Argon2id hash and verify, rehash check, dummy hash
    hashing-gate.ts                 createHashingGate: at most 2 operations at once, 32 waiting
    tokens.ts                       randomToken, sha256Hex, the token and key formats
    db-errors.ts                    isUniqueViolation(err, constraint): walks the cause chain
    users.ts                        createUser, hasUsers, findUserByUsername, resetPassword, listUsers,
                                    setPasswordById, deleteUser, changeOwnPassword
    sessions.ts                     the cookie rules, createSession, findSession, slide, rotate,
                                    deleteSession, purgeExpiredSessions
    api-keys.ts                     createApiKey, listApiKeys, revokeApiKey, revokeAllApiKeys, findApiKey, touchApiKey
    authenticate.ts                 createAuthenticate: a Bearer header first, then the session cookie
    reauth.ts                       reauthenticate: the current password check of sensitive actions
    limits.ts                       the login limit constants and loginUsernameKey
    routes/session.ts               POST and DELETE /session
    routes/me.ts                    GET /me, PATCH /me/password, GET, POST and DELETE /me/api-keys
    routes/users.ts                 GET and POST /users, DELETE /users/:id, POST /users/:id/password
    feature.ts                      createAccounts: the ApiFeature and authenticate; its routes plugin creates the
                                    one username attempt limit that the sign-in, password change and re-authentication share
  api/
    auth.ts                         Authenticate receives the reply; auth gains 'session'; RouteLimit key 'network'
    route-rules.ts                  requireSession, checkOrigin, checkOriginIfPresent; RouteContext.config; verifyRoutes extended
    register.ts                     registers @fastify/cookie in the scope; passes config to the route context
    rate-limit.ts                   the 'network' route-limit key; createAttemptLimit, our own in-memory attempt store
    openapi.ts                      cookieAuth only on session-only routes
  operations/
    config.ts                       Config gains trustProxyIsDefault
    setup.ts                        createSetupGate, prepareSetupToken (startup step 4), token comparison
    site.ts                         getSiteName, siteBody
    third-party.ts                  the third-party.json schema, readThirdParty, toThirdParty
    routes.ts                       siteFeature: GET /site (issue 5); GET and POST /setup (issue 6); PATCH /site, GET /about (issue 9)
    http/address.ts                 networkKey: IPv4 address, IPv6 /48
    http/setup-redirect.ts          registerSetupRedirect: /admin paths to /admin/setup while no user exists
    startup.ts                      step 1 warns while TRUST_PROXY is the default; step 4 calls prepareSetupToken; ServeOptions gains hasUsers
    audit.ts                        AuditContext type
  test/
    accounts.ts                     createTestUser, signIn, bearerFor, ORIGIN, fakePasswords (test helpers)
    auth.ts                         stubAuthenticate takes the reply (ignored)
src/shared/
  accounts.ts                       username, password, key name and body schemas; response schemas
  site.ts                           site name schema; setup, site and about schemas
  problem.ts                        forbidden(detail, title?), conflict(field?, message?, detail?), prefixFields(error, part)
  strings.ts                        new keys: accounts.*, setup.*, site.*, about.*, web.*
src/web/
  main.tsx                          providers and the router
  theme.ts                          Mantine theme: primary colour and contrast fixes (decision 14)
  api/client.ts                     api(): fetch, Problem parsing, ApiError, 401 handling
  api/queries.ts                    useMe, useSite and the query keys
  app/screens.tsx                   the screen registry: one entry per route
  app/Shell.tsx                     layout: header, navigation, user menu, skip link, outlet
  app/PublicLayout.tsx              the centred card for login and setup
  app/RequireSession.tsx            loads /me; sends a signed-out visitor to login with "next"
  app/NotFound.tsx                  "Page not found" inside the shell
  app/next.ts                       safeNext: validates the "next" target
  links/LinksPage.tsx, ToolsPage.tsx    placeholders until M3
  accounts/LoginPage.tsx            issue 8 (issue 5 ships a placeholder)
  accounts/UsersPage.tsx            issue 10
  accounts/AccountPage.tsx          issue 11
  operations/SetupPage.tsx          issue 6
  operations/AboutPage.tsx          issue 9
  test/setup.ts, test/render.tsx    component test set-up (jsdom, Mantine, router, query client)
e2e/
  global-setup.ts                   reads the setup token
  setup.spec.ts                     the setup project, run first
  shell.spec.ts, login.spec.ts, users.spec.ts, account.spec.ts, about.spec.ts
```

`src/web/StartPage.tsx` and `e2e/admin.spec.ts` are removed; their checks move to `shell.spec.ts`.

**accounts** owns users, passwords, sessions, the session cookie, API keys, `authenticate`, re-authentication, the login limits and the accounts endpoints. Every function that touches the database takes the `Db` as its first parameter, as the settings functions do (M1 decision 4).

**api** keeps the framework and gains the session-only option, the Origin hooks, the `network` route-limit key, `createAttemptLimit` and the cookie plugin. It still owns no table and no business route.

**operations** gains the setup token, the setup gate and redirect, the site name, the About data, the `TRUST_PROXY` warning and the routes `/setup`, `/site` and `/about`. It still imports neither `api` nor `accounts`. It writes its routes as a plain Fastify plugin (`FastifyPluginAsyncZod`), and `cli.ts` passes accounts' `hasUsers` and `createUser` in (decision 1). The route option types `auth` and `limit` reach it through the `fastify` module augmentation that `api/auth.ts` declares; that is a type, not an import.

**links** owns the admin shell in the browser (`src/web/app`, `src/web/links`). On the server, `admin-static.ts` keeps serving the built app as in M1; M3 moves it into `src/server/links/` with the link routes.

**shared** gains the account and site schemas, which both the server routes and the admin forms use ([ADR 0003](../adr/0003-stack.md): Zod schemas shared by server and client).

### New public exports

| Module | `index.ts` adds |
|---|---|
| `accounts` (new) | `createAccounts`, `Accounts`, `AccountsDeps`, `Passwords`, `createUser`, `hasUsers`, `findUserByUsername`, `resetPassword`, `purgeExpiredSessions`, `OPERATOR`, `UserRef`, `createApiKey` (test support: `bearerFor` creates keys through it) |
| `api` | `createAttemptLimit`, `AttemptLimit`; `ApiRouteConfig.auth` gains `'session'`, `RouteLimit.key` gains `'network'` |
| `operations` | `AuditContext`, `createSetupGate`, `SetupGate`, `prepareSetupToken`, `registerSetupRedirect`, `siteFeature`, `getSiteName`, `networkKey` |
| `src/shared` | `accounts.ts`, `site.ts` (schemas); `prefixFields` in `problem.ts` |

Inside `api`, `RouteContext` gains `config: Config`, which `checkOrigin` reads; `registerApi` passes `options.config` to it.

### Import rules

The M1 table holds, with these additions:

| File | May import | Never imports |
|---|---|---|
| `src/server/accounts/**` | `src/shared`, its own files, `../operations/index.js`, `../api/index.js`, `@node-rs/argon2`, `drizzle-orm`, `fastify` | deep paths of other modules, `app.ts`, `cli.ts`, `src/server/test` |
| `src/server/operations/**` | as in M1 | `api` and now also `accounts` (no cycle) |
| `src/server/api/**` | as in M1 | `accounts` |
| `src/server/cli.ts`, `app.ts` | also `./accounts/index.js` | deep module paths |
| `src/web/**` | `src/shared`, its own files | `src/server`, inline visible text in `.tsx` (below) |

ESLint changes:
- **Module patterns apply to the server only.** In M1 the `apiModule` and `operationsModule` patterns sit in the catch-all for `src/**`, so they would refuse imports such as `./api/client.js` in the admin app. They move into a `src/server/**` catch-all, and the admin app keeps its folder names (`src/web/api`, `src/web/operations`, `src/web/accounts`). The test-code pattern stays on `src/**`.
- **An `accountsModule` pattern** (`(^|/)accounts(/|$)(?!index\.js$)`) joins the server catch-all, so other modules reach accounts only through its `index.js`.
- **No cycles.** `operations` refuses `**/accounts` and `**/accounts/**`, and `api` refuses the same. `accounts` refuses `app.js` and `cli.js`.
- **No inline visible text in the admin app.** `no-restricted-syntax` in `src/web/**/*.tsx` (not tests) refuses `JSXText` that contains a non-space character. It also refuses a string `Literal` or template literal as the value of the attributes `label`, `description`, `placeholder`, `title`, `aria-label`, `alt`, `error` and `confirmLabel`. Every visible string goes through `t()`.
- **Lint fixture test.** It gains these cases:
  - a deep import into `accounts` from another module fails;
  - `operations` importing `accounts` fails;
  - `src/web/app/x.tsx` importing `../api/client.js` passes;
  - a `.tsx` file with JSX text fails, and one with `label="Name"` fails.

### Dependencies added in M2

| Package | Kind | Reason |
|---|---|---|
| `@node-rs/argon2` | runtime | Argon2id, named by [ADR 0005](../adr/0005-accounts-and-sessions.md). Prebuilt binaries for glibc and musl, so the `node:22-alpine` stages need no compiler and no `allowBuilds` entry |
| `@fastify/cookie` | runtime | Reads the session cookie and writes `Set-Cookie` (decision 17) |
| `@testing-library/react`, `@testing-library/user-event`, `jsdom` | dev | Component tests of the admin app (decision 22) |
| `@axe-core/playwright` | dev | The WCAG 2.2 AA check in the browser tests (decision 22) |

## Diagram

```mermaid
flowchart LR
    browser([Admin app in the browser])
    script([Program with an API key])
    cli([cli.ts: composition])
    redirect[operations: setup redirect for /admin]
    shell[admin-static: built app under /admin]
    api[api scope: limits, credential refusal, cookie parsing]
    hooks[route hooks: identify, limits, requireAuth, requireSession, checkOrigin]
    authn[accounts: authenticate, Bearer header first then cookie]
    acc[accounts routes: session, me, api-keys, users]
    reauth[accounts: re-authentication]
    site[operations routes: setup, site, about]
    gate[operations: setup gate and token]
    hash[accounts: hashing gate, 2 at a time]
    att[api: attempt store per canonical username]
    pg[(PostgreSQL: users, sessions, api_keys, settings)]
    log[(stdout: audit events, setup.token)]
    browser --> redirect --> shell
    browser --> api
    script --> api
    api --> hooks --> authn --> pg
    hooks --> acc
    hooks --> site
    acc --> reauth --> att
    acc --> att
    reauth --> hash
    acc --> hash
    acc --> pg
    site --> gate
    gate -- hasUsers, createUser --> acc
    site --> pg
    cli --> gate
    gate --> log
    acc --> log
```

## Interfaces

### Composition and startup

`cli.ts` builds the parts and hands them to `serve` and `buildApp`; no module builds another module:

```ts
serve({
  hasUsers,                                      // from accounts; used by startup step 4
  createApp: ({ config, logger, database, version }) => {
    const accounts = createAccounts({ db: database.db, config });
    const setup = createSetupGate({ db: database.db, hasUsers });
    return buildApp({
      config, logger, database, version,
      authenticate: accounts.authenticate,       // replaces denyAll
      features: [accounts.feature, siteFeature({ db: database.db, config, version, setup, createUser })],
      setupRequired: setup.required,
      webRoot: fileURLToPath(new URL('../web', import.meta.url)),
    });
  },
});
```

```ts
export interface AccountsDeps {
  db: Db;
  config: Config;
  /** Test seam: the hashing functions; default the Argon2id implementation of passwords.ts. */
  passwords?: Passwords;
}
export interface Passwords {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  verifyDummy(password: string): Promise<false>;
  needsRehash(hash: string): boolean;
}
export interface Accounts { authenticate: Authenticate; feature: ApiFeature }
export function createAccounts(deps: AccountsDeps): Accounts;
```

**`ServeOptions`** gains `hasUsers(db: Db): Promise<boolean>`. Startup step 4, `setupToken`, which M1 left empty, now runs `prepareSetupToken({ db, hasUsers, logger })` (see "First-run setup"). A failure there is a `fatal` line and exit 1, like the other steps.

**`TRUST_PROXY` warning.** (Amendment, [ADR 0032](../adr/0032-trust-proxy-defaults-to-none.md): an unset `TRUST_PROXY` now trusts no proxy and the warning text is the one in `src/shared/strings.ts`, `TRUST_PROXY is not set: no proxy is trusted, so X-Forwarded-For is ignored ...`; a host proxy must set `TRUST_PROXY` to the gateway shown by `/healthz`. The text below is the original.) `Config` gains `trustProxyIsDefault: boolean`, true when the variable is unset or empty. Step 1 then writes `warn` with this text: `TRUST_PROXY is not set: X-Forwarded-For is believed from every private address. Set it to the address of your proxy, or to none.` The Caddy override sets `TRUST_PROXY`, so the reference setup starts without the warning. The sign-in limits assume that `TRUST_PROXY` lists only the real proxy ([ADR 0026](../adr/0026-login-limits-and-hashing-gate.md)).

**`AppOptions`** gains `setupRequired?: () => Promise<boolean>`. When set, `buildApp` calls `registerSetupRedirect(app, { setupRequired, isShellPath })` right after `registerOperationsHttp`, before the admin static files. Tests that do not care leave it unset.

`createAccounts` starts computing the dummy hash at once (see "Passwords"), so the first unknown-user sign-in costs the same as any other.

### API framework changes (issue 2)

```ts
// api/auth.ts
export type Authenticate = (request: FastifyRequest, reply: FastifyReply) => Promise<AuthContext | null>;
export interface ApiRouteConfig {
  auth?: 'required' | 'session' | 'none';      // default 'required'
  limit?: RouteLimit | readonly RouteLimit[];
}
export interface RouteLimit {
  max: number;
  timeWindowMs: number;
  key?: 'caller' | 'address' | 'network' | ((request: FastifyRequest) => string | undefined);   // 'network' from issue 4
}
```

- **`reply` for `authenticate`.** `identify` passes the reply, so `authenticate` can send the refreshed session cookie and clear a dead one. `stubAuthenticate` takes it and ignores it. `AuthContext` is unchanged.
- **`auth: 'session'`.** The route needs a signed-in session. Its `preValidation` is `identify`, `limitCaller`, the route's own limiters, `requireAuth`, then `requireSession`. `requireSession` throws `problem.forbidden(t('api.sessionOnly'))` when `request.auth.via` is `'key'`: 403 `forbidden`, title "Forbidden", detail "This action needs a signed-in session; an API key cannot do it". It runs after authentication and before validation, so a key gets 403 even with an invalid body, and a failed or revoked key still gets 401 from `requireAuth`. In the OpenAPI document such a route declares `security: [{ cookieAuth: [] }]`.
- **`checkOrigin`.** For a route with `auth` `'required'` or `'session'` and a method `POST`, `PUT`, `PATCH` or `DELETE`, `route-rules` appends `checkOrigin` after `requireAuth` (and after `requireSession`). When `request.auth.via` is `'session'`, the `Origin` header must equal `context.config.publicUrl` exactly (both are origins without a trailing slash; `config.publicUrl` is already `new URL(...).origin`). Otherwise it throws `problem.forbidden(t('api.originDetail'), t('api.originTitle'))`: 403, title "Origin not allowed", detail "This request must come from this site's admin interface." A missing header, `Origin: null` and any other value fail. A key needs no `Origin`. `GET` and `HEAD` are never checked and never change state.
- **`checkOriginIfPresent`.** For an `auth: 'none'` route with one of those methods (`POST /session`, `POST /setup`), `route-rules` appends it after the route's limiters: when an `Origin` header is present it must equal `config.publicUrl`, otherwise the same 403. A missing header passes, because no cookie is used yet.
- **Where the Origin check sits.** M1 placed it right after `identify`. It moves behind the limiters and `requireAuth`, so every request that reaches the route hooks is counted before it is refused, and a missing credential is a 401 before any 403. The Origin rule stays the one [ADR 0005](../adr/0005-accounts-and-sessions.md) states; `api` applies it, `accounts` does not repeat it.
- **Hook order** for every route after M2:

  | `auth` | `preValidation`, in order |
  |---|---|
  | `'none'` | `limitPublic`, route limiters, `checkOriginIfPresent` (state-changing methods), `refuseBody` (body-less state-changing routes) |
  | `'required'` | `identify`, `limitCaller`, route limiters, `requireAuth`, `checkOrigin` (state-changing), `refuseBody` |
  | `'session'` | `identify`, `limitCaller`, route limiters, `requireAuth`, `requireSession`, `checkOrigin` (state-changing), `refuseBody` |

  `verifyRoutes` checks the whole prefix up to and including the Origin hook, so no route can lose its session or Origin step.
- **Cookie parsing.** `registerApi` registers `@fastify/cookie` in the api scope, without a secret and without signing, before the features. Only `/api/v1` parses cookies.
- **Problem helpers** (`shared/problem.ts`):
  - `forbidden(detail, title?)` and `conflict(field?, message?, detail?)` take the optional extra member. No slug is added.
  - `prefixFields(error, part)` returns the same `ProblemError` with each `errors[].field` prefixed `<part>.`; it is used where a domain error reaches a route (see "Field names").
  - The catalogue title of `unauthenticated` changes from "Sign in required" to "Authentication required", the title accounts uses for every 401 except the failed sign-in.
- **Production wiring.** `denyAll` stays exported for tests. `cli.ts` passes accounts' `authenticate` from issue 3 on.

### Attempt store and the network key (issue 4)

```ts
// api/rate-limit.ts
export interface AttemptLimit {
  /** Counts one attempt for `key`; throws problem.rateLimited when the count is now over `max`. */
  count(key: string): void;
  /** Takes back one attempt of `key`: used when a current password proves correct. */
  refund(key: string): void;
}
export function createAttemptLimit(spec: {
  max: number; timeWindowMs: number; size: number; now?: () => number;
}): AttemptLimit;
```

- **Our own store.** A counter that a handler calls with its own key, for limits that need the validated body or the caller. It does not use `@fastify/rate-limit`.
- **How it counts.** It is a `Map` used as a least-recently-used list: every access deletes and re-inserts the key. Each entry is `{ count, windowStart }`, with a fixed window of `timeWindowMs`. An entry whose window has passed counts as fresh.
- **Size.** When the map holds more than `size` entries, the oldest entry is dropped.
- **Keys** are normalised to NFC and lower case; a key longer than 64 characters is replaced by its SHA-256.
- **429.** `count` throws `problem.rateLimited(seconds left in the window)`. `refund` never goes below zero.
- **Synchronous.** It needs no Fastify instance and no I/O. `now` is the test seam (default `Date.now`).
- **Where it lives.** It is created inside the accounts routes plugin (`feature.ts`), so each app instance, and each test app, has its own store.

**`network` route-limit key.** `networkKey(ip)` in `operations/http/address.ts` gives the IPv4 address itself, or the IPv6 /48 (for example `2001:db8:1::/48`). A route limit with `key: 'network'` counts by `network:<networkKey>`. For IPv4 that equals the address, so a network limit looser than the address limit never binds there.

### Accounts: exported functions (issue 1)

```ts
export interface UserRef { id: string; username: string }
export interface AuditContext { actor: AuditActor | null; requestId?: string }   // exported by operations

export function createUser(db: Db, input: { username: string; password: string }, ctx: AuditContext,
  passwords?: Passwords): Promise<UserRef>;
export function hasUsers(db: Db): Promise<boolean>;
export function findUserByUsername(db: Db, username: string): Promise<UserRef | undefined>;
export function resetPassword(db: Db, username: string, newPassword: string): Promise<void>;
export function purgeExpiredSessions(db: Db): Promise<number>;   // the number of sessions deleted
```

- **`createUser`** validates with `usernameSchema` and `passwordSchema` (shared), hashes the password before opening a transaction, stores the username in lower case and inserts the row. A unique violation on `users_username_unique` becomes `problem.conflict('username', t('accounts.usernameTaken'))`: 409 with the field. An invalid field is `problem.validation` naming `username` or `password`. It writes `user.created` with `targetUserId` and `targetUsername`. These are `ProblemError`s from `src/shared`, so the M5 command prints their `errors` as they are, and routes prefix them (see "Field names").
- **`hasUsers`** is `SELECT EXISTS (SELECT 1 FROM users)`.
- **`findUserByUsername`** looks up `lower(input)` and returns `{ id, username }`; it never selects the hash.
- **`resetPassword`** is the operator's reset. It applies the same password rule and hashes first. Then, in one transaction, it replaces the hash and deletes every session of the user; API keys are kept. It writes `user.password_reset` with the actor `{ id: 'operator', username: 'operator' }` (exported as `OPERATOR`; a user id is a UUID, so the two never clash). An unknown username is `problem.notFound(t('accounts.userNotFound'))`.
- **`purgeExpiredSessions`** deletes every session with `expires_at <= now` or `created_at <= now - 90 days`.
- **Unique violations** are recognised by `isUniqueViolation(err, constraint)`, which walks the `cause` chain (at most 10 levels, stopping at a cycle, as M1's `isDatabaseUnavailable` does). It looks for an error with `code` `23505` and that `constraint`, because drizzle wraps the driver error.

No function reads or writes a configuration file. No default user exists after the migrations.

### Usernames and passwords (shared rules)

| Rule | Value |
|---|---|
| Username | `^[A-Za-z0-9._-]{3,64}$`: ASCII letters, digits, `.`, `_`, `-` (decision 23). Stored in lower case, so unique without regard to case. The database checks the stored form `^[a-z0-9._-]{3,64}$` |
| Password | 12 to 128 characters, counted as Unicode code points after NFC normalisation (decision 23). No composition rule. The same rule for setup, user creation, resets, the own change and the operator command. At most 512 UTF-16 units are accepted before counting, so a huge string is a 400 before any work |
| Current password | Any string of 1 to 512 UTF-16 units; it is only verified |
| Key name | 1 to 64 characters after trimming, no control characters |
| Site name | 1 to 64 characters after trimming, no control characters (the settings registry trims as in M1) |

Validation messages are catalogue strings and never echo the input: "Use 3 to 64 characters: letters, digits, dot, underscore or hyphen", "Use 12 to 128 characters", "Use 1 to 64 characters".

**Field names.** Every field error a route answers is named `body.<name>`, `query.<name>` or `params.<name>`, as M1 defines for Zod errors: `body.username`, `body.currentPassword`, `body.newPassword`. Errors that come from domain functions (`createUser`, `changeOwnPassword`) name the bare field. The accounts routes and the setup route pass them through `prefixFields(error, 'body')`, so a taken username answers `errors: [{ field: 'body.username', … }]`. Because the route schemas run first, only the 409 reaches a route this way in practice.

### Passwords (`accounts/passwords.ts`, `accounts/hashing-gate.ts`)

```ts
/** @node-rs/argon2's Algorithm is a const enum, which isolatedModules cannot import: its value is named here. */
export const ARGON2ID = 2;
export const ARGON2 = { algorithm: ARGON2ID, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const argon2Passwords: Passwords;   // hash, verify, verifyDummy, needsRehash, all through the gate

export interface HashingGate {
  run<T>(work: () => Promise<T>): Promise<T>;   // throws problem.unavailable when the queue is full
  stats(): { running: number; waiting: number; peak: number };
}
export function createHashingGate(spec: { concurrency: number; queue: number }): HashingGate;
```

- **Input.** The password is normalised to NFC before hashing and before verifying.
- **Format.** Hashes are PHC strings, `$argon2id$v=19$m=19456,t=2,p=1$...`. `verify` answers false for any hash that does not start with `$argon2id$`.
- **Rehash.** After a successful sign-in, a hash with other parameters is replaced. The new hash is computed before the transaction that creates the session, and written inside it.
- **Hash before the transaction.** Every hash and verification runs before `BEGIN`, so no transaction ever waits on the hashing gate.
- **Dummy hash.** Computed once per process from 32 random bytes with `ARGON2`, started by `createAccounts`. An unknown username, and a username that fails the username rule, are verified against it, so they cost one verification like a wrong password ([ADR 0005](../adr/0005-accounts-and-sessions.md)).
- **Hashing gate** ([ADR 0026](../adr/0026-login-limits-and-hashing-gate.md)). One process-wide gate is created with `{ concurrency: 2, queue: 32 }`. Every hash and verification passes it, in arrival order.
  - A request that finds the queue full gets `problem.unavailable(t('accounts.busy'))`: 503, "Too many sign-ins are being checked; try again in a moment."
  - Two concurrent Argon2id operations use at most 2 × 19 MiB, and they leave two of libuv's four threads for file and DNS work.
  - `stats().peak` is the test seam that documents the bound.
  - The queue has one lane. Serving existing usernames first was considered and rejected: the wait would then tell an observer whether a username exists (see ADR 0026).

No password, hash, session token or key is ever passed to the logger, an audit event, an error message or a response other than the one that creates a key.

### Sessions and the cookie (issue 3)

| Rule | Value |
|---|---|
| Token | 32 bytes from `crypto.randomBytes`, base64url without padding (43 characters) in the cookie; `sessions.token_hash` is its SHA-256 in lowercase hex |
| Cookie name | `__Host-sf_session` when `config.publicUrl` starts with `https:`, `sf_session` otherwise. No request header decides it |
| Attributes | `Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age` = seconds until `expires_at` (30 days for a new session), no `Domain`; `Secure` when `https`. A cookie that clears it carries the same attributes with `Max-Age=0` |
| Reading | Only the configured name is read; the other name is ignored. A value that is not 43 base64url characters is treated as no cookie, without a database query |
| Lifetime | `expires_at = now + 30 days` at sign-in |
| Slide | When a request finds `last_seen_at` older than 5 minutes, it sets `last_seen_at = now` and `expires_at = min(now + 30 days, created_at + 90 days)`, and sends the cookie again with the same token. A younger `last_seen_at` writes nothing |
| Maximum age | 90 days from `created_at`, whatever the activity (decision 4) |
| Expiry | A session with `expires_at <= now` or `created_at <= now - 90 days` is deleted when presented and answered 401 with a clearing cookie. A sign-in also deletes the user's expired sessions. `purgeExpiredSessions` deletes all of them |
| New sign-in | Creates a new session and deletes the session of the cookie the request carried, whoever it belonged to |
| Rotation | The own password change gives the current session a new token in the same transaction and sends the new cookie; `created_at` is kept, so rotation never extends the maximum age |
| Times | Every time column of the accounts tables is written by the application from `Date.now()`; the columns have no `DEFAULT`, and the database's `now()` is never used. Tests control time with `vi.setSystemTime` |

### `authenticate(request, reply)` (issues 3 and 7)

`createAuthenticate({ db, config })` returns the function `cli.ts` passes to `buildApp`. It makes one credential check per request:

1. **A Bearer header first.** If the `Authorization` header's scheme is `Bearer` (case-insensitive), only that header counts and the cookie is never tried (issue 7):
   - its value must be `Bearer <key>` with one space and a key of the form `sf_` plus 43 base64url characters; anything else throws `problem.unauthenticated()`, 401 "Authentication required";
   - the key is looked up by its SHA-256, joined with its user. An unknown or revoked key throws the same 401;
   - otherwise `last_used_at` is set when it is null or older than 60 seconds (`UPDATE ... WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $now - 60 s)`), and the result is `{ user, via: 'key', keyId }`.

   Before issue 7, a Bearer header always gives that 401. An `Authorization` header with another scheme, such as `Basic` added by a front proxy, is ignored, and the cookie is tried.
2. **Then the cookie.**
   - No cookie: `null`, and `requireAuth` answers 401 "Authentication required" (title from the catalogue).
   - A cookie of the right form is looked up by its hash, joined with its user.
   - Unknown: clear the cookie and throw 401.
   - Expired, or past its maximum age: delete the row, clear the cookie and throw 401.
   - Valid: slide when due (above) and return `{ user, via: 'session', sessionId }`.

The Origin check and the key restriction are route hooks of `api` (issue 2), not part of `authenticate`. There is no hook, filter or nonce in this path ([ADR 0014](../adr/0014-no-plugin-system-or-custom-pages.md)), and no private or public mode: every non-public route needs a credential.

### Re-authentication (issues 7, 10, 11)

These actions need the caller's current password in the body as `currentPassword`:
- `POST /users`, `DELETE /users/:id` and `POST /users/:id/password` (issue 10);
- `POST /me/api-keys` (issue 7);
- `PATCH /me/password` (issue 11).

A stolen session therefore cannot create users, delete them, take over another account or mint a lasting key. `reauthenticate(request, currentPassword)` does, in order:
1. `attempts.begin(user.username, networkKey(request.ip))`, every time and before any check; over the username limit it is 429, unless the network sent no wrong password in the window and the username's overflow counter has room (decision 27);
2. verify the password through the hashing gate;
3. wrong: answer 400 `validation` with `errors: [{ field: 'body.currentPassword', message: 'The current password is wrong' }]`; the attempt stays counted. When the attempt was let past a full counter, the answer is instead the same 429 as a refused attempt;
4. right: the attempt is given back, so correct passwords do not use up the budget, and the action proceeds.

Counting before verifying means that parallel guesses are refused once the counter is full, before any of them is checked.

### API keys (issue 7)

| Rule | Value |
|---|---|
| Key | `sf_` plus 32 random bytes in base64url (43 characters), 46 characters in all. The full key is in the 201 answer that creates it and nowhere else |
| Stored | `key_hash` (SHA-256 hex) and `key_prefix`, the first 8 characters (`sf_` and 5 more), for display |
| `last_used_at` | Written at most once a minute per key |
| Revocation | Sets `revoked_at`; a revoked key is refused at once with 401 and stays in the list. Revoking a revoked key answers 204 and keeps the first time |
| Bulk revocation | A reset by another user revokes all of the target's keys unless `revokeApiKeys` is `false`. The own password change revokes all of the caller's keys only when `revokeApiKeys` is `true` |
| Restriction | Keys cannot call the `auth: 'session'` routes: 403 `forbidden` with the fixed detail |
| URL | A key in the query string is refused with 400 by the M1 credential refusal, before authentication (decision 24). A key in the body is not read; the request gets 401 |

### Login limits (issue 4)

[ADR 0026](../adr/0026-login-limits-and-hashing-gate.md) records the reasoning. On `POST /session`, in order:

| Limit | Where | Key | Limit |
|---|---|---|---|
| Public limit (M1) | `preValidation`, `limitPublic` | `public:<addressKey>` | 120 per minute |
| Login, per network | `preValidation`, route `limit` `LOGIN_NETWORK_LIMIT` | `network:<networkKey>`: IPv6 /48 | 100 per 15 minutes |
| Login, per address | `preValidation`, route `limit` `LOGIN_ADDRESS_LIMIT` | `address:<addressKey>`: IPv4 address, IPv6 /64 | 10 per 15 minutes |
| Login, per username | handler, after validation, `attempts.begin(key, networkKey)` | `loginUsernameKey(username)` | 10 per 15 minutes; a correct password gives its attempt back, and a full counter refuses only networks with a wrong password in the window, for 10 more verifications (decision 27) |
| Login, past a full username counter | same call, `LOGIN_OVERFLOW_PER_USERNAME` | `loginUsernameKey(username)` | 10 per 15 minutes; then every attempt on the username is refused before verifying |

```ts
export const LOGIN_NETWORK_LIMIT = { max: 100, timeWindowMs: 15 * 60_000, key: 'network' } as const;
export const LOGIN_ADDRESS_LIMIT = { max: 10, timeWindowMs: 15 * 60_000, key: 'address' } as const;
export const LOGIN_USERNAME_LIMIT = { max: 10, timeWindowMs: 15 * 60_000, size: 50_000 } as const;
export const LOGIN_OVERFLOW_PER_USERNAME = { max: 10, timeWindowMs: 15 * 60_000, size: 50_000 } as const;
/** The canonical form of a username that can exist, else undefined (no counter is made for it). */
export function loginUsernameKey(input: string): string | undefined;   // 'Alice' -> 'alice'; 'bad name' -> undefined
```

- **What the route limits see.** They run in `preValidation`, so they count every request that reaches the route hooks, including bodies that are valid JSON but fail the schema. Requests refused earlier, while the body is parsed (415 for another content type, 413 over 64 KB, 400 for malformed JSON), never reach them. Those are counted only by M1's `limitAddress` (1,200 per minute), and none of them costs a hash.
- **Canonical key.** The username counter is keyed by the lower-case form of a name that matches the username rule, which is exactly the stored form. `Alice`, `ALICE` and `alice` share one counter. A name that cannot exist (wrong characters or length) makes no counter; it is still counted per address and per network, and still costs a dummy verification.
- **One set of counters for sign-in, password change and re-authentication.** The accounts routes plugin creates one `PasswordAttempts` (`createPasswordAttempts` in `accounts/limits.ts`): an `AttemptLimit` with `LOGIN_USERNAME_LIMIT`, one with `LOGIN_OVERFLOW_PER_USERNAME` that counts the verifications past a full username counter, and one with `LOGIN_FAILED_NETWORKS` (15-minute window, 50,000 entries, keyed by `networkKey`: an IPv4 address, an IPv6 /48) that marks the networks which sent a wrong password:
  - `POST /session`, the re-authenticated actions and `PATCH /me/password` all count every attempt first and give it back for a correct password (and for a 503 of the hashing queue), so only wrong passwords use the budget;
  - when the username's counter is full, an attempt from a network without a mark is still verified if the overflow counter has room; the network is marked before verifying, so parallel attempts from it get one verification. A correct password goes through and gives its overflow attempt back, a wrong one gets the same 429 Problem with `Retry-After` as an attempt refused at that moment (built then, with the seconds left then);
  - when the overflow counter is used up as well, every attempt on the username is refused before verifying, so at most 20 wrong passwords per username are verified in 15 minutes, whatever the number of addresses;
  - `AttemptLimit.count` returns the start of the window it counted in, and a give-back passes it to `refund`, which does nothing once that window has ended;
  - so the 11th wrong current password in 15 minutes from the same network is answered 429 without being verified.
- **Eviction.** The username store holds 50,000 entries, and only rule-conforming names make entries. Each costs one attempt from an address limited to 10 and a /48 limited to 100 per 15 minutes. Evicting one username's counter therefore takes 5,000 address windows, and with IPv6, 500 different /48 networks. ADR 0026 states the residual risk.
- **429.** Problem `rate-limited` with `retryAfter` and one `Retry-After` header, as in M1. Counters are in memory only, are never logged, and a counter key holds the canonical username only.
- **Proxy trust.** The address and network come from `request.ip`, resolved through `TRUST_PROXY`. The limits hold only when `TRUST_PROXY` lists the real proxy alone (see the startup warning).
- **Concurrent hashing** is bounded by the hashing gate, not by the limits alone.

### Accounts endpoints (issues 3, 7, 10, 11)

All are in the `accounts` feature, under `/api/v1`, JSON only. Dates are ISO 8601 UTC strings that the handlers produce with `Date.prototype.toISOString()` (`z.iso.datetime()` in the response schemas); a missing time is `null`. "Session only" is `auth: 'session'`. Every error is Problem Details as in M1. The Errors column lists the cases specific to the route; 415, 413 and the 429s of the scope apply everywhere. Field errors are named `body.<name>`.

| Method and path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /session` | none (public) | `{ username: string 1–64, password: string 1–512 }` | 201 `{ id, username }`, `Set-Cookie` | 400 missing, empty or non-string field; 401 title "Invalid username or password"; 403 foreign `Origin`; 429 public, network, address or username limit; 503 hashing queue full |
| `DELETE /session` | session only | no body | 204, deletes the session, clearing `Set-Cookie` | 401 (with a clearing cookie when the session is unknown or expired); 403 key or `Origin` |
| `GET /me` | session or key | — | 200 `{ id, username, createdAt, lastLoginAt }` | 401 |
| `PATCH /me/password` | session only | `{ currentPassword, newPassword: password rule, revokeApiKeys?: boolean = false }` | 204. The user's other sessions are deleted. The current session gets a new token and cookie. The user's keys are revoked when `revokeApiKeys` is true | 400 `body.newPassword`, or `body.currentPassword` wrong; 401; 403 key or `Origin`; 429 username limit |
| `GET /me/api-keys` | session or key | — | 200 `{ items: [{ id, name, prefix, createdAt, lastUsedAt, revokedAt }] }`, newest first, revoked included | 401 |
| `POST /me/api-keys` | session only | `{ name, currentPassword }` | 201 the list fields and `key` | 400 `body.name`, `body.currentPassword`; 401; 403 key or `Origin`; 429 username limit |
| `DELETE /me/api-keys/:id` | session only | no body; `id` a UUID | 204, sets `revoked_at` | 400 malformed `params.id`; 404 not a key of the caller; 401; 403 key or `Origin` |
| `GET /users` | session or key | `page`, `pageSize` (M1 pagination) | 200 paged `{ items: [{ id, username, createdAt, lastLoginAt }], page, pageSize, totalItems, totalPages }`, ordered by username | 400 paging; 401 |
| `POST /users` | session only | `{ username, password, currentPassword }` | 201 `{ id, username, createdAt, lastLoginAt: null }` | 400 `body.username`, `body.password`, `body.currentPassword`; 409 `body.username` taken; 401; 403 key or `Origin`; 429; 503 hashing queue full |
| `DELETE /users/:id` | session only | `{ currentPassword }` | 204; the user's sessions and keys go by cascade | 400 malformed `params.id` or `body.currentPassword`; 404; 409 own id ("You cannot delete your own account."); 401; 403 key or `Origin`; 429 |
| `POST /users/:id/password` | session only | `{ password, currentPassword, revokeApiKeys?: boolean = true }` | 204. Every session of that user is deleted, and their keys are revoked unless `revokeApiKeys` is false | 400 `body.password`, `body.currentPassword`; 404; 409 own id ("Change your own password on the account screen."); 401; 403 key or `Origin`; 429; 503 |

**`POST /session`, step by step.** The route limits run first (above). Then:
1. `usernameLimit.count(key)` when `loginUsernameKey(username)` gives a key;
2. read the user by the lower-case name;
3. verify the password, or verify against the dummy hash when there is no user;
4. on failure, write `auth.login_failed` with a `null` actor and only `{ requestId }`, and throw `problem.unauthenticated(t('accounts.invalidCredentials'))`: 401, title "Invalid username or password", the same body, status and headers for an unknown user and a wrong password;
5. on success, compute the new hash if `needsRehash`, then in one transaction: delete the session of the presented cookie, if any; delete the user's expired sessions; insert the new session; set `last_login_at`; write the new hash, if any;
6. set the cookie, write `auth.login` with the user as actor, answer 201.

**`PATCH /me/password`, step by step.**
1. Re-authenticate (count, verify, refund on success).
2. Hash the new password.
3. In one transaction: write the hash; delete every other session of the user; give the current session a new token (`token_hash` replaced, `last_seen_at` and `expires_at` slid, `created_at` kept); revoke all keys when `revokeApiKeys` is true.
4. Send the new cookie, write `user.password_changed`, answer 204.

**Self-protection.**
- A user cannot delete themselves. `DELETE /users/:id` takes `pg_advisory_xact_lock(2, 1)` (namespace 2 is accounts, object 1 user deletion), checks that the caller still exists (401 if not) and that the target is not the caller, then deletes. Two users deleting each other at the same moment therefore cannot leave the instance without users.
- `POST /users/:id/password` refuses the caller's own id with 409 (decision 19), so changing one's own password always goes through `PATCH /me/password`.

**OpenAPI.** Every route has a summary and its schemas. The session-only routes carry `security: [{ cookieAuth: [] }]`, and `POST /session` carries `security: []`. The 201 of `POST /me/api-keys` is the only schema with `key`.

### Audit events

They are written through `audit()` with the M1 allow list, which already holds every field used here (`requestId`, `targetUserId`, `targetUsername`, `keyId`, `keyName`, `count`). Every event in a request passes `requestId`. No event carries a password, a hash, a token or a key.

| Event | Actor | Fields | Written by |
|---|---|---|---|
| `auth.login` | the user | `requestId` | issue 3 |
| `auth.login_failed` | none | `requestId` (never the submitted username) | issue 3 |
| `auth.logout` | the user | `requestId` | issue 3 |
| `user.created` | the caller, or none during setup | `targetUserId`, `targetUsername` | issue 1 (function), issue 10 (route) |
| `user.deleted` | the caller | `targetUserId`, `targetUsername` | issue 10 |
| `user.password_reset` | the caller, or `operator` | `targetUserId`, `targetUsername`, `count` (keys revoked) | issue 1 (function), issue 10 (route) |
| `user.password_changed` | the user | `requestId`, `count` (keys revoked) | issue 11 |
| `apikey.created`, `apikey.revoked` | the user | `keyId`, `keyName` | issue 7 |
| `setup.completed` | the new user | `requestId` | issue 6 |
| `site.renamed` | the user | `requestId` (not the name) | issue 9 |
| `setup.failed` | none | `requestId` | issue 6 (wrong or missing token) |

### First-run setup (issue 6)

**Token (startup step 4, `prepareSetupToken`).**
- When `hasUsers(db)` is false: create 24 random bytes in base64url (32 characters), store `setup_token_hash` (its SHA-256 hex) with `setSetting`, and write one line through `logger.child({}, { level: 'info' })`, so it appears whatever `LOG_LEVEL` says: `{ "level": 30, "event": "setup.token", "token": "<token>", "msg": "setup token: open /admin/setup and enter it" }`. Each start replaces the previous token.
- When a user exists: `deleteSetting(db, 'setup_token_hash')` removes a stale hash, and no token is made.
- This is the only line that holds a secret on purpose. It is not an audit event and does not go through `audit()`.

**Gate (`createSetupGate`).**

```ts
export interface SetupGate {
  /** True while no user exists. Once false, it stays false for the life of the process, without another query. */
  required(): Promise<boolean>;
  /** Runs `work` alone: one setup at a time in this process. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  markDone(): void;
}
export function createSetupGate(deps: { db: Db; hasUsers(db: Db): Promise<boolean> }): SetupGate;
```

**Redirect (`registerSetupRedirect`).** A root `onRequest` hook. It takes the path with M1's `requestPath(url)`, the same decoding function the security headers use. A path that cannot be decoded is never redirected; it reaches the catch-all's 400. The hook acts on a `GET` or `HEAD` whose path:
- is `/admin` or starts with `/admin/`;
- is not `/admin/setup` or `/admin/setup/`;
- passes `isShellPath`: not under `/admin/assets/` and without a static file extension, the same rule `shellFallback` uses.

For such a request it awaits `setupRequired()`. When that is true, it answers 302 with `Location: /admin/setup` and `Cache-Control: no-store`. Every other path, including `/`, `/api/*` and `/healthz`, is never redirected. After setup the gate answers from memory, so the hook costs nothing.

**`POST /setup` handler**, inside `setup.exclusive`:
1. if `required()` is false: 404 `not-found`;
2. read `setup_token_hash` and compare `sha256(token)` with it using `crypto.timingSafeEqual` on the two 32-byte buffers. A missing or empty `token`, a missing hash or a mismatch all give the same 403, title "Setup token invalid", detail "Use the token from the server log, or restart the container to get a new one.", and write `setup.failed`;
3. `createUser(db, { username, password }, { actor: null, requestId })`; its 400 or 409 pass through `prefixFields(error, 'body')`;
4. `markDone()`, `setSetting(db, 'site_name', siteName)`, `deleteSetting(db, 'setup_token_hash')`, write `setup.completed`;
5. answer 201 `{ username }`. No cookie is set; the form sends the person to sign in.

If step 4 fails after the user exists, setup is closed anyway, the site name stays "Shortforge" (editable on About), and the next start deletes the stale hash.

### Operations endpoints (issues 5, 6 and 9)

One feature named `site`, built by `siteFeature(deps)` in `operations/routes.ts`. Issue 5 creates it with `GET /site`, issue 6 adds the setup routes, issue 9 adds the rest:

| Method and path | Auth | Request | Success | Errors | Issue |
|---|---|---|---|---|---|
| `GET /site` | none (public) | — | 200 `{ siteName, publicUrl, publicStats, siteTimezone }` | 429 | 5 |
| `GET /setup` | none (public) | — | 200 `{ required: boolean }` | 429 | 6 |
| `POST /setup` | none (public), plus `limit: { max: 10, timeWindowMs: 900_000, key: 'address' }` | `{ token?: string ≤ 200, siteName, username, password }` | 201 `{ username }` | 400 field list (`body.<name>`); 403 "Setup token invalid"; 403 foreign `Origin`; 404 after setup; 429 setup or public limit; 503 hashing queue full | 6 |
| `PATCH /site` | session only | `{ siteName }` | 200 the same object as `GET /site` | 400 `body.siteName`; 401; 403 key or `Origin` | 9 |
| `GET /about` | session only | — | 200 `{ version, yourls: { name, url, licence }, components: [{ name, version, licence, url, date? }] }` | 401; 403 key | 9 |

- **`siteTimezone`** is added to `GET /site` as M1 decided, so the admin app formats dates in `SITE_TIMEZONE`.
- **`getSiteName(db)`** is the stored name or "Shortforge" (the settings default). It is exported for later page routes. When `GET /site` fails, the admin app shows "Shortforge".
- **`yourls`** is `{ "name": "YOURLS", "url": "https://yourls.org", "licence": "MIT" }` ([ADR 0001](../adr/0001-independent-mit-licensed-rewrite.md)).
- **`components`** come from `dist/third-party.json`, read once at the first call, validated with Zod and kept. A missing file (development, tests) gives `[]`; an invalid file is logged once at `error` and also gives `[]`. `date` is used only by the geolocation database entry that statistics adds in M4.
- **`third-party.json`** is written in the Dockerfile's `build` stage, which gains `COPY scripts ./scripts`, by `pnpm licenses list --prod --json | pnpm exec tsx scripts/third-party.ts > dist/third-party.json`. The pure function `toThirdParty(licencesJson)` in `operations/third-party.ts` turns pnpm's output into `[{ name, version, licence, url }]`, one entry per package and version, sorted by name. It lists every production package, direct and transitive (decision 25).
- **No outbound calls.** Nothing is fetched at run time, and there is no version check.

### Shared schemas (`src/shared/accounts.ts`, `src/shared/site.ts`)

`usernameSchema`, `passwordSchema`, `currentPasswordSchema`, `keyNameSchema`, `loginBodySchema`, `passwordChangeBodySchema`, `newUserBodySchema`, `deleteUserBodySchema`, `passwordResetBodySchema`, `apiKeyBodySchema`, `meSchema`, `userSchema`, `apiKeySchema`, `createdApiKeySchema`; `siteNameSchema`, `setupStatusSchema`, `setupBodySchema`, `siteSchema`, `siteBodySchema`, `aboutSchema`. Bodies are `z.strictObject` as the route rules require. The admin forms validate with the same schemas before sending, and the API client parses each answer with its response schema.

### Strings

New catalogue namespaces: `accounts.*` (problem titles and details, validation messages, `busy`), `setup.*`, `site.*`, `about.*`, `startup.trustProxyDefault`, `api.sessionOnly`, `api.originTitle`, `api.originDetail`, and `web.*` for every text of the admin app. The admin app imports `t` from `src/shared/strings.ts`; there is one catalogue. Texts the user sees, among others:

| Key | Text |
|---|---|
| `accounts.invalidCredentials` | Invalid username or password |
| `accounts.currentPasswordWrong` | The current password is wrong |
| `problem.unauthenticated.title` | Authentication required |
| `api.sessionOnly` | This action needs a signed-in session; an API key cannot do it |
| `api.originTitle` | Origin not allowed |
| `setup.tokenInvalid` | Setup token invalid |
| `web.login.loggedOut` | Logged out successfully |
| `web.login.setupDone` | Setup complete. Sign in. |
| `web.login.sessionEnded` | Your session has ended. Sign in again. |
| `web.login.retry` | Too many attempts. Try again in {minutes} minutes. (`retry1` for one minute) |
| `web.users.resetDone` | The password of {name} was reset. Their sessions were signed out and their API keys revoked. (`resetDoneKeysKept`: …and their API keys kept.) |
| `web.users.revokeKeys` | Also revoke their API keys |
| `web.account.revokeKeys` | Also revoke all my API keys |
| `web.account.keyOnce` | Copy it now. It is shown only once and cannot be shown again. |

### Screens

The admin app is the React app under `/admin` ([ADR 0009](../adr/0009-admin-interface.md), [ADR 0020](../adr/0020-packaging-admin-app-and-country-database.md)). Routes below are relative to the router's basename `/admin`. Each mockup is a self-contained HTML file using the theme of decision 14 and real texts; the prototypes it follows were approved earlier.

| Screen | Route | Layout | Components (Mantine) | States | Follows | Mockup | Issue |
|---|---|---|---|---|---|---|---|
| Admin shell | every shell route | `Shell` | `AppShell` with header and collapsible navbar on small screens, `Burger`, `NavLink` entries Links, Tools, Users, Account, About; user `Menu` ("Signed in as alice", Account, Sign out); skip link; `NotFound` | loading (`/me` pending: centred `Loader` with an accessible label); error other than 401 (`Alert` with "Try again"); 401 (to Login with `next`); unknown route ("Page not found" inside the shell); Links and Tools placeholders | header of the link list prototype | [shell.html](M2-screens/shell.html) | 5 |
| Login | `/login` | `PublicLayout` | `Paper`, `TextInput` username, `PasswordInput`, `Button` Sign in, `Alert` | initial; notices "Logged out successfully", "Setup complete. Sign in.", "Your session has ended. Sign in again."; wrong credentials (`Alert role=alert`); 429 with minutes; field errors; submitting (button busy, fields kept) | login prototype | [login.html](M2-screens/login.html) | 5 (placeholder), 8 |
| First-run setup | `/setup` | `PublicLayout` | `Paper`, `Alert` with the log instructions, `TextInput` token, site name, username, `PasswordInput` password and repeat, `Button` | loading (`GET /setup`); form; not required (redirects to Login); 403 token; 400 field errors beside their fields; passwords differ (checked in the browser); 429; network error | setup prototype | [setup.html](M2-screens/setup.html) | 6 |
| Users | `/users` | `Shell` | `Table`, `Pagination`, `Modal` Add user, `Modal` Reset password (with "Also revoke their API keys", checked), `Modal` Delete confirmation; each dialog has a "Your password" field; `Alert` | loading (`Skeleton` rows); only you (the list always holds you; a hint offers Add user); error `Alert` with "Try again"; dialog errors under their fields; 409 username taken under Username; wrong own password under "Your password"; success `Alert role=status` | users prototype | [users.html](M2-screens/users.html) | 10 |
| Account | `/account` | `Shell` | Change password `Paper` with two `PasswordInput`s and the `Checkbox` "Also revoke all my API keys"; API keys `Table`; create key `TextInput` name and `PasswordInput` "Your password"; `Modal` "Your new API key" with `Code` and `CopyButton`; `Modal` Revoke confirmation | keys loading; no keys ("No API keys yet."); error; wrong current password under its field; 429; key created (dialog, shown once); revoked row ("Revoked 15 Nov 2026") | account prototype | [account.html](M2-screens/account.html) | 11 |
| About | `/about` | `Shell` | Version and credit `Paper`; site name `TextInput` with Save; third-party `Table` in a scroll area | loading; error; saved (`Alert role=status`); 400 under the field; components empty ("No third-party list in this build.") | no prototype; the criteria of #25 | [about.html](M2-screens/about.html) | 9 |

**Changes from the prototypes.**
- The navigation has no "API" entry until the reference page exists (M6).
- On the Users screen, your own row shows "You" and a link to Account instead of Reset and Delete (decision 19).
- Adding, resetting and deleting users, and creating a key, ask for your own password (re-authentication).
- The reset dialog offers "Also revoke their API keys" (checked), and the password change offers "Also revoke all my API keys" (unchecked). The texts say what happens to sessions and keys separately.
- Buttons and links use the darker brand shade of decision 14, so their text passes WCAG AA contrast.

**Admin app structure (issue 5).**
- **Screen registry.** `app/screens.tsx` holds `ScreenDef[]`: `{ path, element, layout: 'shell' | 'public', nav?: { label: StringKey; order: number } }`. The router and the navigation are built from it, so a module adds a screen by adding an entry, without editing `Shell`. In M2: Links (`/`, order 10), Tools (`/tools`, 20), Users (`/users`, 30), Account (`/account`, 40), About (`/about`, 50), and the public Login and Setup. The user menu also links to Account.
- **API client.** `api<T>(method, path, { body?, schema, on401? })` calls `/api/v1` with `credentials: 'same-origin'` and JSON.
  - It answers `undefined` for 204 and parses success with `schema`.
  - Any non-2xx becomes an `ApiError { status, slug, title, detail, errors, retryAfter?, requestId }`, parsed with `problemSchema`. A body that is not Problem Details becomes a generic `server-error`, and a network failure `{ status: 0, slug: 'network' }`.
  - Field errors are matched to form fields by dropping the `body.` prefix.
  - On 401, unless `on401: 'throw'` (the login and setup forms, and sign-out), it calls the router's `onUnauthenticated` before throwing.
  - The browser sends `Origin` on same-origin `POST`, `PATCH` and `DELETE` by itself.
- **401 and "next".**
  - `onUnauthenticated` navigates, through the router, to `/login?next=<path and search>`, with the notice "Your session has ended. Sign in again." There is no notice when the visitor simply was not signed in.
  - After sign-in, `safeNext(next)` accepts only a path that starts with one `/`. The path must contain no `\`, no ASCII control character (U+0000 to U+001F and U+007F), no scheme and no `//`, and must not be `/login` or `/setup`. Anything else becomes `/`.
  - All navigation goes through the router's `navigate`; the app never assigns `window.location`.
- **Query cache.** The Login page clears the query cache, except the public site query, when it mounts. Neither the 401 handler nor sign-out clears it earlier: a query still mounted in the shell would refetch `/me` at once.
- **Waiting for the site.** The shell and the public layout show the centred `Loader` with the visible text "Loading…" until `GET /site` has answered once, with data or with an error, so that the site name does not change under the reader. A failed read does not hold them back (the name is then "Shortforge"), and the query is not refetched on focus or on mount.
- **Sign out.** `DELETE /session` with `on401: 'throw'`. A 204 and a 401 (the session had already ended; the server has cleared the cookie) both lead to the same result: go to `/login` with the notice "Logged out successfully" (router state; the login screen keeps the notice and replaces the history entry without it once read, because the browser keeps history state across a reload). Any other error shows an `Alert` and stays (decision 26).
- **The created API key.** The key from `POST /me/api-keys` lives only in the mutation's result while the dialog is open. It is never written to the query cache, and the key list is refetched instead. Closing the dialog calls the mutation's `reset()`, so the key is gone from memory the app holds.
- **Setup redirect in the browser.** The Login screen calls `GET /setup` once; when `required` is true it replaces itself with `/setup`. The server redirect covers page loads; this covers the Vite development server and client navigation.
- **Titles and focus.** Each screen has one `h1` and sets `document.title` to "<screen> · <site name>". After navigation, focus moves to the `h1`. Landmarks are `header`, `nav` and `main#content`, and the skip link "Skip to content" is the first focusable element.
- **Theme.** `MantineProvider` with `theme.ts` and `defaultColorScheme="auto"`; the existing `/admin/color-scheme.js` prevents a flash of the other scheme.
- **Dates** use `formatDateTime(date, siteTimezone)` from `src/shared/format.ts`, with the zone from `GET /site`.

### Operator and contributor documentation touched in M2

- **README, "Quick start with Compose":**
  - after `docker compose up -d`, read the token with `docker compose logs shortforge | grep setup.token`, open `PUBLIC_URL/admin`, complete setup and sign in;
  - restart the container for a new token;
  - set `TRUST_PROXY` to your proxy's address (the Caddy override does this), or to `none` when nothing proxies; otherwise the sign-in limits can be bypassed with forged `X-Forwarded-For` headers and startup warns.
- **README and CONTRIBUTING, "Development":**
  - with `pnpm dev`, set `PUBLIC_URL=http://localhost:5173` so the `Origin` check matches the Vite server; `vite.config.ts` proxies `/api` and `/healthz` to port 3000;
  - `pnpm e2e` needs a fresh database (`docker compose ... down -v` first). `e2e/global-setup.ts` reads the token from `E2E_SETUP_TOKEN`, or from `docker compose -f compose.yaml -f compose.dev.yaml logs --no-log-prefix shortforge`.
- **`.env.example`:** the `TRUST_PROXY` comment says to set it to the proxy's address.

## Data

**Migration order.** Two migrations, generated by `drizzle-kit generate` from `src/server/accounts/schema.ts`, appended to the journal after `0000_settings`:

| Order | File | Issue | Creates |
|---|---|---|---|
| 1 | `drizzle/0001_users_sessions.sql` (`--name users_sessions`) | 1 | `users`, `sessions` |
| 2 | `drizzle/0002_api_keys.sql` (`--name api_keys`) | 7 | `api_keys` |

The numbers follow merge order. If two branches generate a migration at the same time, the second rebases, deletes its file and journal entry, and generates again; the CI schema check catches a stale journal.

Time columns have no `DEFAULT`: the application writes every time (see "Sessions and the cookie"). The `settings` table of M1 keeps its own default.

```sql
-- 0001_users_sessions.sql
CREATE TABLE "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "username" text NOT NULL,
  "password_hash" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "last_login_at" timestamp with time zone,
  CONSTRAINT "users_username_unique" UNIQUE("username"),
  CONSTRAINT "users_username_format" CHECK ("username" ~ '^[a-z0-9._-]{3,64}$'),
  CONSTRAINT "users_password_hash_argon2id" CHECK ("password_hash" LIKE '$argon2id$%')
);
--> statement-breakpoint
CREATE TABLE "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token_hash" text NOT NULL,
  "user_id" uuid NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash"),
  CONSTRAINT "sessions_token_hash_format" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");

-- 0002_api_keys.sql
CREATE TABLE "api_keys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "name" text NOT NULL,
  "key_hash" text NOT NULL,
  "key_prefix" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "last_used_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash"),
  CONSTRAINT "api_keys_key_hash_format" CHECK ("key_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "api_keys_key_prefix_format" CHECK ("key_prefix" ~ '^sf_[A-Za-z0-9_-]{5}$'),
  CONSTRAINT "api_keys_name_length" CHECK (char_length("name") BETWEEN 1 AND 64)
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "api_keys_user_id_idx" ON "api_keys" USING btree ("user_id");
```

| Table | Owner | Rules |
|---|---|---|
| `users` | accounts | Username unique and in its stored form (check); only Argon2id hashes (check); `id` is a UUID |
| `sessions` | accounts | Only token hashes, unique; cascade on user delete; index on `user_id` |
| `api_keys` | accounts | Only key hashes, unique; display prefix; cascade on user delete; index on `user_id` |
| `settings` | operations | Unchanged. `site_name` written by setup and `PATCH /site`; `setup_token_hash` by step 4, deleted by setup |

`gen_random_uuid()` is built into PostgreSQL 13 and later, so no extension is needed. No column holds an IP address or a user agent. Personal data is the username, the hashes and the creation, sign-in and use times; deleting a user removes all of it (M3 adds `links.created_by ... ON DELETE SET NULL`).

**Existing data.** Nothing to move: M1 created no user. An installation that ran M1 has an empty `settings` table or only `site_name`; step 4 creates the token on the first M2 start.

## Error handling and edge cases

**Answers by cause.**

| Cause | Answer |
|---|---|
| No credential on a non-public route | 401 "Authentication required", `WWW-Authenticate: Bearer` |
| Unknown, expired or malformed session cookie | 401 "Authentication required" and a clearing `Set-Cookie` |
| A Bearer header that is not a valid, active key, even with a valid cookie | 401 "Authentication required"; the cookie is not tried |
| An `Authorization` header with another scheme | Ignored; the cookie decides |
| Wrong sign-in | 401 "Invalid username or password", identical for unknown user and wrong password |
| Wrong current password on a re-authenticated action | 400 `body.currentPassword`, counted on the caller's username |
| Key on a session-only route | 403 `forbidden`, fixed detail, before validation |
| Session with a foreign or missing `Origin` on `POST`, `PATCH` or `DELETE` | 403 "Origin not allowed" |
| Foreign `Origin` on `POST /session` or `POST /setup` | 403 "Origin not allowed"; no `Origin` passes |
| `text/plain` or another content type on any body route, `POST /session` included | 415 `unsupported-media-type` (M1 rule; decision 24) |
| An API key in the query string | 400 `validation` from the M1 refusal, before authentication (decision 24) |
| Wrong or missing setup token | 403 "Setup token invalid" |
| Setup after a user exists | 404 for a well-formed `POST /setup` (see below); `GET /setup` gives `required: false` |
| Hashing queue full | 503 `unavailable` |
| Database down | 503 `unavailable` from the M1 catch-all; the setup redirect hook lets the error reach the catch-all, which answers the generic 503 page |

**Edge cases.**
- **Validation before 404 on setup.** Validation runs before the handler, so after setup a `POST /setup` with an invalid body gets 400 rather than 404. Nothing is revealed: the rules are public, and `GET /setup` already says setup is over.
- **Two setups at once.** `exclusive` serialises them in the process; the second finds `required()` false and gets 404. Running two application processes on one database is not supported ([ADR 0002](../adr/0002-single-application-and-database.md)); the unique username still prevents two users with one name.
- **Users removed outside the application.** If an operator empties `users` with SQL, the running process keeps `required()` false; a restart creates a new token and reopens setup.
- **Concurrent deletes.** Two users deleting each other are serialised by the advisory lock; the second finds its own account gone and gets 401.
- **Deleted while signed in.** The cascade removes the user's sessions and keys, so their next request gets 401, and the admin app goes to Login.
- **Password change.** The other sessions of the user are deleted, the current one gets a new token, and keys are revoked only on request.
- **Reset by another user.** All the target's sessions are deleted, and their keys are revoked unless the caller unticks the box. The operator's command keeps the keys.
- **Sign-out with an ended session.** The server answers 401 and clears the cookie; the app shows "Logged out successfully" all the same (decision 26).
- **Maximum age.** A session ends 90 days after sign-in even when used every day; the user signs in again.
- **Login while signed in as someone else.** The presented session is deleted, whoever it belonged to, and the new user gets a new session.
- **Cookie on plain HTTP.** `sf_session` without `Secure`; startup already warns when `PUBLIC_URL` is `http` on a non-local host. The cookie name never depends on `X-Forwarded-Proto`.
- **Two cookies of the same name.** The parser keeps the first, which the browser sends first; `__Host-` cookies cannot be planted from a subdomain.
- **Session slide and the browser cookie.** The cookie is re-sent only when the server slides, so the browser's copy expires at most 5 minutes before the server's.
- **Clock changes.** Expiry and slide compare application time with stored times; a large backwards clock jump at most delays a slide.
- **Attempt store eviction and resets.** See "Login limits" and ADR 0026. A process restart resets every counter ([ADR 0011](../adr/0011-built-in-rate-limiting.md)).
- **Lockout.** Ten wrong attempts on a username lock that username for up to 15 minutes, for everyone. A flood from many networks can also fill the hashing queue so that sign-ins get 503. Both are accepted denial-of-service risks ([ADR 0026](../adr/0026-login-limits-and-hashing-gate.md)); the operator can still reset a password from the command line in M5.
- **Huge inputs.** Passwords are capped at 512 UTF-16 units and bodies at 64 KB (M1) before any hashing.
- **Setup token in the log.** The token is in the container log until rotation removes it; it is useless once a user exists (the hash is deleted and the routes answer 404).
- **No JavaScript.** The admin app needs JavaScript ([ADR 0009](../adr/0009-admin-interface.md)); the setup redirect is the only server-side admin page behaviour.

## Testing approach

The levels are those of M1: unit (Vitest, no database), integration (Vitest with Fastify `inject` on a real PostgreSQL, `*.integration.test.ts`), contract (each answer checked against its route's schema and content type), component (Vitest with jsdom, new) and end to end (Playwright on the image).

**Vitest and tool set-up** (issue 5).
- `vitest.config.ts` gets two projects:
  - `server`: `src/server/**` and `src/shared/**`, `*.test.ts`, environment `node`;
  - `web`: `src/web/**/*.test.tsx`, environment `jsdom`, the React plugin, and `src/web/test/setup.ts`, which adds `matchMedia` and `ResizeObserver` for Mantine.
- Coverage includes `src/**/*.{ts,tsx}` and excludes `src/**/*.test.{ts,tsx}`, `src/server/test/**` and `src/web/test/**`.
- `tsconfig.web.json` already includes `src/web`, so the `.test.tsx` files are type-checked.
- ESLint's test-file globs already cover `*.test.tsx`.
- `src/web/test/render.tsx` renders a component with Mantine, a memory router and a fresh query client, and mocks `fetch`.

**Test seams.**
- `createAccounts({ db, config, passwords })` accepts a `Passwords` fake (`fakePasswords` in `src/server/test/accounts.ts`). It hashes in microseconds and can be made slow on demand, so integration tests stay fast and concurrency tests are controlled. One test file per issue that hashes uses the real Argon2id implementation.
- `createHashingGate(...).stats().peak` reports the highest number of concurrent operations.
- `createAttemptLimit({ now })` takes a clock.
- Session and key times follow `vi.setSystemTime`.

**Shared test helpers** (`src/server/test/accounts.ts`):
- `createTestUser(db, { username?, password? })` calls `createUser` and returns `{ id, username, password }`;
- `signIn(app, username, password)` posts to `/api/v1/session` and returns the `Cookie` header;
- `bearerFor(db, userId, name?)` creates a key through `createApiKey` and returns the `Authorization` header;
- `ORIGIN` is `testConfig().publicUrl`;
- `fakePasswords(options?)` is the fast `Passwords` fake.

Integration tests of accounts build the app with `createAccounts`, so they use the real `authenticate`. Only the M1 framework tests keep `stubAuthenticate`.

**Authentication matrix** (`src/server/auth-matrix.integration.test.ts`). Issue 2 creates it with fixture routes and the stub. Issue 3 switches it to the real `authenticate`, and every issue that adds a session-only route adds its row. Each row runs these cases:
- no credential: 401;
- a session with `Origin`: passes the hooks (a 400 for a re-authenticated route without `currentPassword` counts as passing);
- a session without `Origin`: 403 on state-changing methods;
- a session with a foreign `Origin`: 403;
- a valid key: passes on `required` routes, and gets 403 with the fixed detail on `session` routes, also with an invalid body;
- a revoked key: 401;
- a Bearer header with a bad key and a valid cookie: 401;
- `Authorization: Basic …` with a valid cookie: the cookie decides.

The session rows are `DELETE /session`, `PATCH /me/password`, `POST /me/api-keys`, `DELETE /me/api-keys/:id`, `POST /users`, `DELETE /users/:id`, `POST /users/:id/password`, `PATCH /site` and `GET /about`. The "either" rows are `GET /me`, `GET /me/api-keys` and `GET /users`. A second user runs the session rows, since all users are equal.

**Secret probes.** Every accounts and setup integration test file uses distinctive probe values for passwords, tokens and keys. It ends by asserting that no captured log line contains any of them, nor any `$argon2id$` string.

**Absence checks** (cheap tests, issue 9):
- the OpenAPI document has no path or parameter named `signature`, and no route takes a password or key in the query;
- with `globalThis.fetch`, `http.request` and `https.request` spied on, startup and `GET /about` make no outbound call.

| Issue | Unit | Integration (PostgreSQL) | Contract, component and end to end |
|---|---|---|---|
| 1 Users | Username and password rules at their limits (2, 3, 64, 65 characters; 11, 12, 128, 129 code points; NFC form; 513 UTF-16 units refused); `argon2Passwords.hash` gives `$argon2id$v=19$m=19456,t=2,p=1$` (real Argon2id); `verify` false for a non-Argon2id hash; `needsRehash`; `createHashingGate`: `peak` never above 2 with 10 concurrent slow jobs, keeps order, 503 for the 33rd waiter; `isUniqueViolation` finds `23505` with the constraint one and two levels down the `cause` chain, and stops on a cycle | Migration creates the tables, constraints, cascade and index (from `information_schema`); time columns have no default; no IP or user-agent column; `createUser` lowercases, refuses invalid fields naming them, 409 on `ALICE` after `alice`; `hasUsers` false then true; `findUserByUsername('ALICE')` returns `{ id, username }` only; `resetPassword` replaces the hash, deletes the sessions, keeps the keys, logs `user.password_reset` with actor `operator`, 404 for an unknown name; deleting a user removes sessions (cascade); no user after migrations; secret probes | Lint fixture: a deep import into `accounts`, and `operations` importing `accounts`, fail |
| 2 Framework | `route-rules`: `auth: 'session'` gets `requireSession` and `cookieAuth` security; state-changing routes get `checkOrigin` or `checkOriginIfPresent`; `checkOrigin` reads `RouteContext.config`; `verifyRoutes` fails when either is removed; `problem.forbidden`, `conflict` and `prefixFields` | Authentication matrix with the stub and fixture routes (`required`, `session`, `none` `POST`); 403 key restriction before a body validation error; `HEAD` of a session `GET` gets the same hooks; OpenAPI shows `cookieAuth` only on session routes | Contract: the 403 bodies validate against `Problem`; lint fixture: `src/web` importing `./api/client.js` passes |
| 3 Sessions | Cookie name and attributes for both schemes; token format; slide rule with a fake clock (4 min 59 s writes nothing, 5 min 1 s slides); `expires_at` never beyond `created_at + 90 days`; `authenticate` for no cookie, malformed, unknown, expired, past maximum age, `Basic` header with a cookie | `POST /session` 201 with the exact `Set-Cookie` (both schemes; `X-Forwarded-Proto: https` with an `http` URL still gives `sf_session` without `Secure`); only the hash stored; identical 401 body and headers for unknown and wrong; a spy on `passwords.verifyDummy` proves the dummy verification ran; 400 for `{}`, `""` and `username: ["x"]` naming `body.username`; `text/plain` 415; re-login deletes the presented session and the user's expired ones; expired session 401 and row deleted; a session 90 days old is refused even when used yesterday; `DELETE /session` 204 and reuse 401 with a clearing cookie; `POST /session` with a foreign `Origin` 403 and without one 201; `GET /me` dates are ISO strings; `purgeExpiredSessions` deletes only expired and over-age rows; audit lines, `auth.login_failed` without username or actor; authentication matrix switched to the real `authenticate` | Contract for the three routes; the OpenAPI document lists them |
| 4 Login limits | `loginUsernameKey` (case, invalid names give `undefined`); `createAttemptLimit` with a fake clock: the 11th `count` throws with the seconds left, `refund` lowers the count and never below zero, the window resets, the oldest entry is dropped at `size + 1`, keys are normalised; `networkKey` (IPv4 unchanged, IPv6 /48, IPv4-mapped) | 11th attempt from one address with different usernames 429 with `Retry-After`; 11th for one username from 11 addresses (`remoteAddress` with `TRUST_PROXY=none`) 429; the 101st attempt from 101 addresses of one IPv6 /48 429, while a second /48 still passes; `Alice` and `alice` share the counter; unknown usernames counted alike; successes never fill the counter; with the counter filled by failures from address A, the right password from address B signs in, and from A it is 429; a wrong password over the full counter from a fresh address is the same 429 and marks its network; 50 addresses past a full counter get 10 verifications, then all are refused before verifying; a stolen session guessing from many /64s of one /48 is verified once; a give-back across a window boundary changes nothing; the Retry-After of a slow wrong password equals that of a refusal at the same moment; a forged `X-Forwarded-For` from an untrusted peer does not change the counters; the window resets after 15 minutes (`vi.setSystemTime`); a body failing the schema is counted per address, a `text/plain` body is not (415); the 121st public call per minute 429; a username failing the rule makes no counter (a valid name still has its 10 attempts afterwards); with 10 concurrent sign-ins and slow `fakePasswords`, the gate's `peak` is 2 (documented bound); startup warns while `TRUST_PROXY` is unset and not when it is set | — |
| 5 Shell | `safeNext` refuses `//x`, `/\x`, `https:x`, `/a%0Ab` decoded and every control character, `/login`; screen registry builds routes and navigation in order | `GET /admin/anything` serves the app (unchanged); unknown `/api/v1` path stays Problem 404; `GET /site` answers the default name and `siteTimezone` | Component: layout with navigation, site name ("Shortforge" when `GET /site` fails) and user menu; the menu opens and closes with the keyboard; a 401 from a query leads to `/login?next=…` with the notice; Sign out calls `DELETE /session` and shows Login with "Logged out successfully", also when it answers 401; the API client maps a Problem with `errors`; a site name `<script>alert(1)</script>` renders as text; lint fixture for inline JSX text. Playwright: signed-out `/admin` leads to the Login placeholder; the shell renders without CSP violation. The browser flow that signs in through the shell lands with issue 8, once setup exists |
| 6 Setup | Token comparison: equal, different, missing, wrong length | Step 4: token logged once with `LOG_LEVEL=fatal`, only the hash stored, a second start replaces it, with a user the stale hash is deleted and no line written; `POST /setup` 201, user created, site name stored, hash deleted, no `Set-Cookie`; wrong and missing token same 403; invalid fields 400 named `body.<name>`; afterwards `GET` gives `required: false` and `POST` 404; two parallel correct requests make one user; 11th `POST` from one address 429; the public limit covers `GET /setup` and `GET /site`; `/admin` and `/admin/users` 302 to `/admin/setup` while required; `/admin/setup`, `/admin/assets/x.js`, `/admin/%zz`, `/` and `/api/v1/site` not redirected; after setup no redirect; secret probes | Contract for the two routes; component: field errors under their fields, the 403 message, passwords that differ; Playwright setup project (below) |
| 7 API keys | Key format and prefix; Bearer parsing (scheme case, extra spaces, wrong prefix) | Create 201 with `key` after re-authentication, wrong `currentPassword` 400 and counted, list never shows the key, only hash and prefix stored; list includes revoked with `revokedAt`; revoke 204, another user's key 404, revoked key 401 at once; key in query 400 (M1 refusal); key in body 401; bad Bearer with valid cookie 401; key on `POST` and `DELETE /me/api-keys` 403 before validation; key reads `GET /me`, `GET /me/api-keys` and needs no `Origin`; `last_used_at` written at most once a minute (fake clock); keys removed with their user (cascade); secret probes; matrix rows | Contract for the three routes |
| 8 Login screen | — | — | Component: one error for 401, field errors for 400, minutes from `retryAfter` on 429, the notices, busy button; Playwright login flows (below) with the accessibility check |
| 9 About | `toThirdParty` with a fixture of pnpm's output; `readThirdParty` with a missing and an invalid file | `GET /about` for a session, 401 without, 403 for a key; `PATCH /site` 200 and trimmed, 400 for 65 characters, 401, 403 for a key and for a foreign `Origin`; `GET /site` gives the new name; absence checks; matrix rows | Contract for both routes; CI `build` job checks that the image holds a non-empty `/app/dist/third-party.json`; Playwright About flow with the accessibility check |
| 10 Users | — | `GET /users` paged, no hash, for session and key; `POST /users` 201, 400, 409 named `body.username`, wrong `currentPassword` 400, key 403; `DELETE /users/:id` with `currentPassword` 204, with the rows in `users`, `sessions`, `api_keys` counted before and after (erasure); 404, 409 for self; two users deleting each other leave one; `POST /users/:id/password` 204: the target's old cookie 401 and their keys 401, and with `revokeApiKeys: false` the keys still work; 409 for self, 404; the 11th wrong `currentPassword` 429 without verification (spy); a second user manages users and keys; audit lines; matrix rows | Contract for the four routes; component: dialogs with "Your password", the revoke box checked by default, own row without actions; Playwright users flow with the accessibility check |
| 11 Account | — | `PATCH /me/password` 204: the old cookie 401, the new cookie works, `created_at` unchanged, the other session 401, keys kept; with `revokeApiKeys: true` keys 401; wrong current password 400 on `body.currentPassword`; the 11th wrong in 15 minutes 429 without verification (spy); sign-in attempts and wrong current passwords share the counter; a correct password is refunded; new password of 11 characters 400 on `body.newPassword`; key 403; `user.password_changed` without any password; matrix row | Contract; component: the key dialog shows the key once, the query cache never holds it, and closing the dialog resets the mutation; Playwright account flow with the accessibility check |

**Browser flows** (Playwright on the image, CI `e2e` job, a fresh database each run):
- **Projects.** `setup` runs `e2e/setup.spec.ts` first, with `retries: 0`; `chromium` runs the other specs and depends on it. The setup spec reads `GET /api/v1/setup` first and skips itself when `required` is false, so a second run on the same database passes.
- **The setup token.** `e2e/global-setup.ts` takes it from `E2E_SETUP_TOKEN`, or reads it from the Compose logs. The admin it creates has a fixed test username and password, used only to create the users of the other specs.
- **Addresses.** Each spec file sets its own `X-Forwarded-For` (a TEST-NET address) through `test.use({ extraHTTPHeaders })`, so the per-address limit does not couple the files. The 11-wrong-attempts test has an address of its own. The default `TRUST_PROXY` trusts the Docker bridge the test runner connects through.
- **Users.** Every test creates a fresh user through the API, so no test depends on another's password or counter.
- **Accessibility.** `@axe-core/playwright` runs with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`, and must report no violation. It runs in the light scheme, and in the dark scheme for the shell.

The flows:
1. **Setup** (`setup.spec.ts`): `/admin` redirects to `/admin/setup`; a wrong token shows "Setup token invalid"; the right token creates the first user and lands on Login with "Setup complete. Sign in."; `/admin/setup` then shows Login; accessibility check of the setup screen.
2. **Login** (`login.spec.ts`):
   - `/admin/users` signed out leads to Login and, after sign-in, back to Users;
   - wrong credentials show one error and keep the username;
   - the user menu shows "Signed in as …", and Sign out shows "Logged out successfully";
   - 11 wrong attempts from the test's own address show the retry time;
   - accessibility check.
3. **Shell** (`shell.spec.ts`, replacing `admin.spec.ts`): the skip link moves focus to the content; an unknown admin route shows "Page not found" inside the shell; no CSP violation; accessibility check in both schemes. `foundation.spec.ts` keeps its checks, with the CSP page check moved from `/admin` to `/admin/login`.
4. **Users** (`users.spec.ts`):
   - add a user with your own password;
   - reset their password, after which their open session ends, their key stops working and the new password works;
   - delete them after the confirmation;
   - your own row offers no Delete or Reset;
   - accessibility check with each dialog open.
5. **Account** (`account.spec.ts`):
   - change the password: the page stays signed in, and a second browser context signed in as the same user is sent to Login;
   - create a key with your password: it is shown once, it can be copied, and `GET /api/v1/me` with it answers 200;
   - revoke it, and the same call answers 401;
   - accessibility check with the key dialog open.
6. **About** (`about.spec.ts`): it shows the version and the YOURLS credit; change the site name, and the header and `GET /api/v1/site` show the new name; accessibility check.

### Build order

| Order | Issue | Depends on | Can run with | Notes |
|---|---|---|---|---|
| 1 | #17 Users, password hashing and user functions | M1 | 2 | Adds `@node-rs/argon2`, migration 0001, the hashing gate, the shared rules, the `accountsModule` lint pattern |
| 2 | #31 Real authentication framework | M1 | 1 | Only `api`, `shared`, the lint configuration and test files; adds `@fastify/cookie`, the matrix test with the stub |
| 3 | #18 Sessions, sign-in, sign-out, authenticate | 1, 2 | — | Wires `accounts.authenticate` into `cli.ts`; switches the matrix to it |
| 4 | #34 Login rate limits | 3 | 5 | Adds `createAttemptLimit`, the `network` key and `networkKey`, the `TRUST_PROXY` warning; touches `accounts/limits.ts`, `routes/session.ts`, `api/rate-limit.ts`, `operations/http/address.ts` |
| 5 | #19 Admin shell | 3 | 4 | Adds the web test set-up, the lint rule for inline text, `siteFeature` with `GET /site`. The Login placeholder has the heading, the notices and a plain sign-in form without the 429 and accessibility work of issue 8 |
| 6 | #20 First-run setup | 1, 2, 5 | 7 | Fills startup step 4; first e2e user |
| 7 | #36 API keys | 2, 3, 4 | 6 | Migration 0002; the Bearer branch; re-authentication (needs the attempt store of issue 4) |
| 8 | #35 Login screen | 4, 5, 6 | 9 | Replaces the placeholder; the shell's browser sign-in flow |
| 9 | #25 About screen, About endpoint and site name | 3, 5, 6 | 8 | Adds `scripts/third-party.ts` and the Dockerfile lines |
| 10 | #37 User management and users screen | 7, 8 | 11 | |
| 11 | #38 Own password change and account screen | 4, 7, 8 | 10 | |

At most two issues run at once ([ADR 0023](../adr/0023-delivery-workflow.md)). The parallel pairs are (1, 2), (4, 5), (6, 7), (8, 9) and (10, 11):
- In (1, 2), only issue 1 touches `accounts`, and only issue 2 touches `api`. Both touch the ESLint configuration in separate blocks.
- In (4, 5), only issue 4 touches `api` and the login route, and only issue 5 touches `src/web` and `operations/routes.ts`.
- In (6, 7), both add catalogue strings, and only issue 7 adds a migration.
- In (10, 11), both add rows to the matrix test; the merge conflict is in one table.

Issue 2 comes before issue 3, although the tracker listed #18 as a dependency of #31 (decision 2); the tracker dependency is changed with this design. The criteria of #31 that need real sessions and keys are proven by the matrix test once issues 3 and 7 switch it to the real `authenticate`.

## Decisions

1. **Composition without cycles.** `operations` keeps importing neither `api` nor `accounts`. Its routes are a plain Fastify plugin, and `cli.ts` passes `hasUsers` and `createUser` in, as M1 passed the app factory to `serve`. `accounts` imports `operations` and `api`. Every accounts function that touches the database takes the `Db` explicitly (M1 decision 4).
2. **Framework first.** The api part of #31 is built before sessions, against the stub: `auth: 'session'`, the Origin hooks, `reply` for `authenticate` and the cookie plugin. Sessions, keys and every session-only route then use it instead of growing their own checks. The tracker dependency of #31 on #18 is removed.
3. **Origin check and key restriction are route hooks of `api`.** They are not part of `authenticate`. `auth: 'session'` is the route option that M1 reserved; the Origin check runs after the limits and `requireAuth` ([ADR 0005](../adr/0005-accounts-and-sessions.md), [ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md)). Public state-changing routes refuse a foreign `Origin` when one is sent.
4. **Sessions.**
   - Tokens are 32 random bytes; only the SHA-256 is stored.
   - The cookie name and `Secure` come from `PUBLIC_URL` alone.
   - The slide is throttled to one write per 5 minutes.
   - A new sign-in deletes the presented session, and the own password change rotates the current token in the same transaction.
   - A session lasts at most 90 days from sign-in. [ADR 0005](../adr/0005-accounts-and-sessions.md) states "30 days, sliding" and no maximum; this cap is an addition within its intent, so a stolen cookie that is kept in use still ends. The ADR is not changed.
   - Every time is computed in the application, so tests control the clock and the tables have no time defaults.
5. **Hashing.**
   - Argon2id is used with the fixed parameters of [ADR 0010](../adr/0010-container-deployment-and-configuration.md), through `@node-rs/argon2` ([ADR 0005](../adr/0005-accounts-and-sessions.md)); the algorithm number is a named constant because the library's const enum is unavailable under isolated modules.
   - Passwords are normalised to NFC. The dummy hash is computed once per process.
   - Every hash runs before its transaction.
   - One gate allows 2 concurrent operations with a queue of 32, in one lane ([ADR 0026](../adr/0026-login-limits-and-hashing-gate.md)).
6. **Login limits** ([ADR 0011](../adr/0011-built-in-rate-limiting.md), [ADR 0026](../adr/0026-login-limits-and-hashing-gate.md)).
   - Per address: 10 per 15 minutes. Per IPv6 /48: 100 per 15 minutes. Both are route limits that run before validation.
   - Per canonical username: 10 per 15 minutes, as an attempt limit in the handler, keyed by the stored form of a name that can exist. It has our own 50,000-entry store, created in the accounts routes plugin and shared with re-authentication and the password change. All of them count every attempt first and give back a correct password; a full counter refuses only networks that sent a wrong password in the window, for at most 10 more verifications per username (decision 27).
   - The limits assume that `TRUST_PROXY` lists only the real proxy, and startup warns while it is unset.
7. **API keys.**
   - A key is `sf_` plus 43 base64url characters; only its SHA-256 and an 8-character prefix are stored.
   - A Bearer header is tried first and never falls back to the cookie. Any other `Authorization` scheme is ignored.
   - `last_used_at` is written at most once a minute.
   - A reset by another user revokes the target's keys by default; the own change does so on request.
8. **Self-protection and re-authentication.**
   - A user can neither delete themselves nor reset their own password through the users endpoint.
   - Deletions are serialised by the advisory lock `(2, 1)`. Advisory-lock namespace 2 belongs to accounts, as namespace 1 belongs to operations.
   - Adding, deleting and resetting users, creating a key and changing one's own password all need the current password.
9. **Setup.**
   - The token is logged through an `info` child logger, so `LOG_LEVEL` cannot hide it.
   - The comparison is constant-time on SHA-256 digests.
   - An in-process lock and a gate that remembers "done" protect the handler.
   - A root `onRequest` hook does the `/admin` redirect only for shell paths, using the same decoded path as the security headers, and costs nothing after setup.
10. **Errors from domain functions are `ProblemError`s.** `createUser`, `resetPassword` and the others throw `problem.*` from `src/shared` with bare field names. Routes prefix them with `body.`, and the M5 command prints them as they are. Unique violations, found by walking the `cause` chain, become 409 with the field ([ADR 0004](../adr/0004-data-model-integrity.md)).
11. **Shared schemas.** The account and site rules live once in `src/shared` and serve the routes, the OpenAPI document and the admin forms ([ADR 0003](../adr/0003-stack.md)). Dates are written with `toISOString()`.
12. **About data.** `third-party.json` is generated from `pnpm licenses list --prod` at image build; the server only reads it. Nothing is fetched at run time ([ADR 0010](../adr/0010-container-deployment-and-configuration.md): no reporting, no update check).
13. **Navigation in M2.** Links and Tools are present with placeholder pages ("Link management is not available yet.") until M3 replaces them before the first release; there is no "API" entry until M6.
14. **Theme and contrast** ([ADR 0009](../adr/0009-admin-interface.md)). Mantine's defaults with the brand colour blue, and three changes so that AA contrast holds:
    - `primaryShade` is 8 in both schemes. `blue.8` `#1971c2` gives 5.0:1 with white text, where Mantine's default shade 6 gives 3.7:1;
    - the dimmed text colour is `gray.7` `#495057` in the light scheme and `dark.1` in the dark scheme;
    - the error colour is `red.9` `#c92a2a`.
    The axe check enforces this in both schemes.
15. **Strings.** One catalogue in `src/shared/strings.ts` serves server and browser. A lint rule refuses inline JSX text and literal labels in the admin app.
16. **ADRs.** [ADR 0025](../adr/0025-migration-runner.md) is accepted: the migration runner is built and tested as designed. [ADR 0026](../adr/0026-login-limits-and-hashing-gate.md) is accepted with the per-/48 limit.
17. **Cookie handling.** `@fastify/cookie` in the api scope parses the cookie and serialises `Set-Cookie`, without secret or signing. It was chosen over a hand-written parser because cookie attribute and encoding details are easy to get wrong.
18. **Per-/48 sign-in limit.** IPv6 /48 networks are limited to 100 sign-in attempts per 15 minutes, in addition to the per-address limit. A per-IPv4-/24 limit is not added: IPv4 addresses are scarce enough that the per-address limit binds.
19. **Own password only through the account screen.** `POST /users/:id/password` refuses the caller's own id with 409, and the Users screen shows "You" with a link to Account instead of Reset and Delete.
20. **Lint patterns.** The module-boundary patterns move to a `src/server/**` block; the admin app keeps its folder names `api`, `operations` and `accounts`. An `accountsModule` pattern is added with its fixture.
21. **Tracker order.** Issue 2 (#31) is built before issue 3 (#18); see decision 2.
22. **Browser-side test tooling.** Component tests use Vitest with jsdom and Testing Library in a second Vitest project. The accessibility check is `@axe-core/playwright` in the browser tests.
23. **Usernames and passwords.** Usernames use ASCII letters only, which avoids look-alike names and makes "stored in lower case" exact. Passwords are NFC-normalised before counting and hashing.
24. **Criteria amended to the M1 rules.**
    - #18 asked for 400 on a non-JSON content type at `POST /session`; the M1 rule answers 415 `unsupported-media-type` for every body route, and that stays.
    - #36 asked for 401 when a key is sent in the query string; the M1 credential refusal answers 400 before authentication, and that stays.
    The two criteria are read accordingly.
25. **Third-party list.** About lists every production package of the image, direct and transitive, because the image distributes them all.
26. **Sign-out with an ended session.** `DELETE /session` stays session-only, because [ADR 0006](../adr/0006-rest-api-with-api-keys-and-openapi.md) lists only `POST /session` as public. For an expired or unknown session it answers 401 and clears the cookie. The admin app treats that 401 like a 204 and shows "Logged out successfully".
27. **Amendment after the pre-release security review: sign-in lockout.** Counting successful sign-ins and sharing the counter with the password checks let one address lock any username out of sign-in and the re-authenticated actions indefinitely. Only wrong passwords now use the per-username budget: sign-in gives a correct password's attempt back, as re-authentication already did. When the counter is full, a correct password from a network (an IPv4 address, an IPv6 /48) without a wrong password in the window still goes through, while the per-username overflow counter (10 per 15 minutes) has room; once it is used up, every attempt on the username is refused before verifying. The bounds per username and window are therefore at most 10 wrong passwords plus at most 10 overflow verifications, whatever the number of addresses, on sign-in and on the password checks alike. Marks are kept per network, give-backs only apply in the window they were counted in, and a refused or late-refused attempt gets its 429 with the `Retry-After` of that moment. [ADR 0026](../adr/0026-login-limits-and-hashing-gate.md) records the amendment.

## Open questions

None. The eight questions of the first draft are settled by decisions 13, 16 to 19, 21 to 23 and 25, each on its recommendation except the brute-force limits, where the per-/48 limit was added (decision 18).
