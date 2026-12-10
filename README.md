# Shortforge

Shortforge is a self-hostable URL shortener: one Node.js application and one PostgreSQL database, run with Docker Compose.

Shortforge is an unofficial rewrite of [YOURLS](https://yourls.org) in TypeScript. It is not affiliated with or endorsed by the YOURLS project. We credit YOURLS for the idea and the experience it gave its users; Shortforge shares no code or logo with it. See [ADR 0001](docs/adr/0001-independent-mit-licensed-rewrite.md).

## Status

Under construction. Only the project skeleton exists: a health endpoint and an empty admin start page. There are no releases yet.

## Quick start with Compose

You need Docker with Compose. This runs the published image; nothing is built. The image appears with the first release (a `v*` tag); until then, build it from a clone instead:

```sh
cp .env.example .env            # then fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, and the password in DATABASE_URL)
docker compose -f compose.yaml -f compose.dev.yaml up -d --build
```

With a release available:

```sh
cp .env.example .env            # then fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, and the password in DATABASE_URL)
docker compose pull
docker compose up -d
```

Set `SHORTFORGE_VERSION` in `.env` to run a specific release (the default is `latest`). The application listens on <http://127.0.0.1:3000>, on this machine only; PostgreSQL is not published. `/admin` is the admin app and `GET /healthz` reports the version and the database state.

To serve a domain with automatic TLS, set `SHORTFORGE_DOMAIN` in `.env`, point the domain at your machine and add the Caddy override. Only Caddy listens publicly, on ports 80 and 443:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d
```

Back up the database with `docker compose exec db pg_dump -U shortforge shortforge > backup.sql` (use your `POSTGRES_USER` and `POSTGRES_DB`).

## Development

You need Node.js 22 (see `.nvmrc`), pnpm and Docker.

```sh
pnpm install
cp .env.example .env              # fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, and the password in DATABASE_URL)
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # PostgreSQL on 127.0.0.1:5432
pnpm dev                          # reads .env; server on :3000, admin app on :5173/admin/
```

| Command          | What it does                                                  |
| ---------------- | ------------------------------------------------------------- |
| `pnpm lint`      | ESLint and Prettier check                                     |
| `pnpm format`    | Format the code with Prettier                                 |
| `pnpm typecheck` | `tsc --noEmit` for server and web                             |
| `pnpm test`      | Vitest; the integration test reads `DATABASE_URL` from `.env` |
| `pnpm build`     | Build the admin app and the server into `dist/`               |
| `pnpm start`     | Run the built server                                          |
| `pnpm e2e`       | Playwright against a running stack (see below)                |

To build and run the whole stack from source, and to run the browser tests against it (the same `.env`; Compose builds the container's `DATABASE_URL` from the `POSTGRES_*` values):

```sh
docker compose -f compose.yaml -f compose.dev.yaml up -d --build --wait
pnpm e2e
docker compose -f compose.yaml -f compose.dev.yaml down -v
```

Install the browser once with `pnpm exec playwright install chromium`.

## Documentation

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Architecture decisions](docs/adr/README.md)
- [Infrastructure](docs/architecture/infrastructure.md)

## Licence

[MIT](LICENSE).
