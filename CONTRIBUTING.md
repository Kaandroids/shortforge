# Contributing to Shortforge

Thank you for your interest. Shortforge is an MIT-licensed, self-hostable URL shortener: an unofficial TypeScript rewrite of YOURLS. This guide is for people and for AI agents alike; both follow the same workflow ([ADR 0023](docs/adr/0023-delivery-workflow.md)).

## Before you start

- **Issues:** look for an existing issue, or open one describing the problem or the change.
- **Design:** read the decisions in [`docs/adr/`](docs/adr/README.md) before changing something they cover. A change to a decision is a new ADR that supersedes the old one, never an edit of an accepted ADR.
- **Security problems:** do not open a public issue; see [SECURITY.md](SECURITY.md).

## Development setup

You need Node.js 22, pnpm and Docker.

```sh
pnpm install
(umask 077 && cp .env.example .env) # then fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, SHORTFORGE_DB_PASSWORD and the password in DATABASE_URL)
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # PostgreSQL for development and tests
pnpm dev                        # server and admin app with reload; reads .env
```

With `pnpm dev`, set `PUBLIC_URL=http://localhost:5173` in `.env`, so that the `Origin` check matches the Vite server; `vite.config.ts` proxies `/api` and `/healthz` to the server on port 3000.

The importer's tests also need a YOURLS source database. Set `MARIADB_ROOT_PASSWORD` and `MYSQL_ROOT_PASSWORD` in `.env`, start both servers with `docker compose -f compose.yaml -f compose.dev.yaml --profile importer up -d mariadb mysql`, and set `YOURLS_TEST_MYSQL_URL` and `YOURLS_TEST_MYSQL8_URL` as `.env.example` shows. Without them those tests are skipped locally; in CI they always run, on MariaDB 10.11 and MySQL 8.4.

The checks CI runs ([ADR 0024](docs/adr/0024-ci-checks.md)):

```sh
pnpm lint          # ESLint and Prettier check
pnpm typecheck     # tsc --noEmit
pnpm test          # Vitest unit, integration and component tests (needs the db service and .env)
pnpm e2e           # Playwright against the built image under Compose; needs a fresh database (`down -v` first)
```

The browser tests take the one-time setup token from `E2E_SETUP_TOKEN`, or read it from the Compose logs.

## Workflow

1. **One issue, one branch:** `issue/<number>-<slug>`, from an up-to-date `main`. Agents use one git worktree per issue, with at most two issues in progress at a time.
2. **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`. An agent's commits end with its `Co-Authored-By` line.
3. **Tests come with the change:** the acceptance criteria and tests listed in the issue are part of it. A change without its tests is not finished.
4. **Pull request:** open one against `main` with the template filled in and `Closes #<number>` in the body. Keep it to one issue.
5. **Review:** every pull request gets two reviews, one for correctness, tests and design, one for security. Findings are fixed or answered in the pull request.
6. **Merge:** `main` is protected; CI must be green and the branch up to date. Pull requests are squash-merged once CI and the reviews pass. The maintainer may review or stop any pull request at any time.
7. **Milestones:** each milestone starts with a short technical design committed under `docs/design/`, before its code.

## Code guidelines

- **Language:** TypeScript in strict mode, ES modules. Server code is in `src/server`, the admin app in `src/web`, and shared schemas in `src/shared`.
- **Texts:** every visible text of the admin app comes from the string catalogue in `src/shared/strings.ts` (`t('key')`); ESLint refuses text written inline in a component.
- **Validation:** validate every input with the route's Zod schema. Return errors as Problem Details, and never return internal details.
- **Personal data:** no IP addresses, user agents, cookies, tokens or long URLs in logs or the database beyond what the ADRs allow.
- **Dependencies:** add one only with a reason in the pull request, and only with a licence compatible with MIT.

## Licence

By contributing, you agree that your contribution is licensed under the [MIT licence](LICENSE).
