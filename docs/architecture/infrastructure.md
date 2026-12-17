# Infrastructure

## Overview

Shortforge is self-hosted. Each installation is one Docker Compose stack, with the application and PostgreSQL 17, on a machine its operator controls. Caddy terminates TLS in front of it. The project itself runs no cloud resources: CI on GitHub Actions builds and tests the image and publishes it to the GitHub Container Registry on version tags ([ADR 0022](../adr/0022-infrastructure-and-releases.md)). The reference installation is a single VM with 2 GB of RAM ([ADR 0010](../adr/0010-container-deployment-and-configuration.md)).

## Deployment diagram

```mermaid
flowchart LR
    visitor([Visitor or admin browser])
    caddy{{Caddy, TLS on the operator's domain}}
    shortforge[shortforge container: Node.js 22]
    db[(PostgreSQL 17 volume)]
    geo[(Bundled country database)]
    ghcr{{GitHub Container Registry}}
    ci([GitHub Actions])
    visitor --> caddy
    caddy --> shortforge
    shortforge --> db
    shortforge --> geo
    ci --> ghcr
    ghcr -. docker compose pull .-> shortforge
```

## Runtime and services

| Component | Service | Size | ADR |
|---|---|---|---|
| Application | `shortforge` container (Node.js 22): redirects, API, admin app, background tasks | 512 MB memory limit, Node heap capped at 384 MB | [0002](../adr/0002-single-application-and-database.md), [0010](../adr/0010-container-deployment-and-configuration.md) |
| Database | `postgres:17-alpine` on a named volume | 512 MB memory limit, `shared_buffers` 128 MB | [0004](../adr/0004-data-model-integrity.md), [0010](../adr/0010-container-deployment-and-configuration.md) |
| TLS proxy | Caddy 2, in the optional `compose.caddy.yaml` override or installed on the host | small | [0010](../adr/0010-container-deployment-and-configuration.md) |
| Image registry | GitHub Container Registry, `ghcr.io/kaandroids/shortforge` | - | [0022](../adr/0022-infrastructure-and-releases.md) |
| CI | GitHub Actions on the public repository | free tier for public repositories | [0024](../adr/0024-ci-checks.md) |

## Environments

| Environment | Purpose | Deployed from | How | Data |
|---|---|---|---|---|
| development | Building and debugging | the developer's machine | `docker compose -f compose.yaml -f compose.dev.yaml up -d db`, server and Vite on the host | local volume, test data only |
| CI | Checking every pull request and `main` | GitHub Actions | ephemeral Compose stacks and service containers per run | created and dropped per run |
| installation (including the showcase) | Serving real users | a released image tag | the operator runs `docker compose pull` and `docker compose up -d` behind Caddy | the operator's PostgreSQL volume |

## Network and access

- **Public ports:** only Caddy listens publicly (80 and 443). The application listens on port 3000 on the loopback interface of the host only (`127.0.0.1:3000`), and PostgreSQL is not published.
- **Client address:** the application trusts forwarding headers only from the proxies in `TRUST_PROXY`, which defaults to Docker's private ranges.
- **Outbound connections:** the application connects only to the sites whose page titles it fetches, through the guarded fetch. It makes no other outbound connection.

## Configuration and secrets

- **Environment variables:** all configuration comes from them, validated at startup, with `.env.example` listing every variable. Secret values (`DATABASE_URL` with its password, `POSTGRES_PASSWORD`) live only in the operator's `.env`, which is never committed.
- **CI:** uses only the repository's built-in `GITHUB_TOKEN`. There are no other secrets.
- **Credentials:** the application generates its session tokens, API keys and setup token at run time and stores only their hashes.

## Observability

- **Logs:** structured JSON lines on stdout with request ids and audit events. Docker rotates them (10 MB, 3 files per service), and they are read with `docker compose logs` ([ADR 0013](../adr/0013-logging-and-health.md)).
- **Health:** `GET /healthz` reports the version, the database state and the client address the application resolved. Docker's health check uses it.
- **Metrics and tracing:** none. Operators who want uptime alerts point an external monitor at `/healthz`.

## Cost estimate

| Environment | Monthly estimate | Assumptions |
|---|---|---|
| development | 0 | the developer's own machine |
| CI and registry | 0 | GitHub Actions and the Container Registry are free for public repositories |
| reference installation | about 5 EUR | one 2 GB VM at a budget EU host; the domain and backups are extra |

## Operations

- **Install:**
  1. Copy `compose.yaml`, `compose.caddy.yaml`, `Caddyfile`, `initdb/10-shortforge-role.sh` and `.env.example`.
  2. Set the variables.
  3. Run `docker compose -f compose.yaml -f compose.caddy.yaml up -d`.
  4. Read the setup token from `docker compose logs shortforge`, then complete `/admin/setup`.
- **First release (one time):** after the first `v*` tag has published the image, make the GHCR package `shortforge` public and link it to the repository (package settings on GitHub), so that `docker compose pull` works without a login.
- **Upgrade:** set `SHORTFORGE_VERSION` in `.env` to the new image tag, run `docker compose pull`, then `docker compose up -d`. Migrations run at startup. An installation from before the application role existed (it connected as `POSTGRES_USER`) is recreated instead: back up with `pg_dump -U <old POSTGRES_USER>`, run `docker compose down -v`, set `POSTGRES_USER=postgres` and the new `SHORTFORGE_DB_*` variables (the old superuser name must not be reused as `SHORTFORGE_DB_USER`), start the stack, restore with `psql -U postgres` and reassign ownership to the application role (README, "Security of the deployment").
- **Roll back:** run the previous image tag. If the new version ran a migration, first restore the backup taken before the upgrade.
- **Back up:** `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump` under `umask 077` (the maintenance superuser), kept by the operator's own retention (README, "Backup and restore").
- **Restore:** `docker compose stop shortforge`, load the dump with `pg_restore --clean --if-exists --single-transaction` as the maintenance superuser, then `docker compose start shortforge` (README, "Backup and restore").
