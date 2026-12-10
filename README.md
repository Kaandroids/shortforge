# Shortforge

Shortforge is a self-hostable URL shortener: one Node.js application and one PostgreSQL database, run with Docker Compose.

Shortforge is an unofficial rewrite of [YOURLS](https://yourls.org) in TypeScript. It is not affiliated with or endorsed by the YOURLS project. We credit YOURLS for the idea and the experience it gave its users; Shortforge shares no code or logo with it. See [ADR 0001](docs/adr/0001-independent-mit-licensed-rewrite.md).

## Status

Under construction. Only the project skeleton exists: a health endpoint and an empty admin start page. There are no releases yet.

## Quick start with Compose

You need Docker with Compose.

```sh
cp .env.example .env            # then set every value marked change-me
docker compose up -d --build
```

The application listens on <http://localhost:3000>. `/admin` is the admin app and `GET /healthz` reports the version and the database state.

To serve a domain with automatic TLS, set `SHORTFORGE_DOMAIN` in `.env`, point the domain at your machine and start the stack with the Caddy override (it replaces the published application port with ports 80 and 443):

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d --build
```

Back up the database with `docker compose exec db pg_dump -U shortforge shortforge > backup.sql` (use your `POSTGRES_USER` and `POSTGRES_DB`).

## Development

You need Node.js 22 (see `.nvmrc`), pnpm and Docker.

```sh
pnpm install
cp .env.example .env              # use 127.0.0.1 instead of db in DATABASE_URL
docker compose up -d db           # PostgreSQL on 127.0.0.1:5432
pnpm dev                          # server on :3000, admin app on :5173/admin/
```

| Command          | What it does                                                |
| ---------------- | ----------------------------------------------------------- |
| `pnpm lint`      | ESLint and Prettier check                                   |
| `pnpm format`    | Format the code with Prettier                               |
| `pnpm typecheck` | `tsc --noEmit` for server and web                           |
| `pnpm test`      | Vitest; the integration test needs `DATABASE_URL`           |
| `pnpm build`     | Build the admin app and the server into `dist/`             |
| `pnpm start`     | Run the built server                                        |
| `pnpm e2e`       | Playwright against a running stack (`docker compose up -d`) |

Install the browser once with `pnpm exec playwright install chromium`.

## Documentation

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Architecture decisions](docs/adr/README.md)
- [Infrastructure](docs/architecture/infrastructure.md)

## Licence

[MIT](LICENSE).
