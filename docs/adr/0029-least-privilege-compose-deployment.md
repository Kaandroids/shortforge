---
id: 0029
status: accepted
date: 2026-12-17
features: [operations, importer]
supersedes: none
---
# The Compose deployment runs with least privilege: a non-superuser database role, only the variables each service needs, hardened containers and a pinned image version

## Context

The deployment decision (0010) runs the application and PostgreSQL from one Compose file configured by environment variables, behind Caddy on a 2 GB machine. The infrastructure decision (0022) lists the shipped files and publishes the image as a version and as `latest`. Neither says which database role the application uses, which variables reach which container, or how the containers are restricted. The Compose file of the first milestones:
- connects the application as `POSTGRES_USER`, the role the PostgreSQL image creates as the cluster's superuser. A superuser can read and write files and run programs in the database container (`COPY ... FROM PROGRAM`), so any SQL injection would become command execution;
- passes the whole `.env` to the application with `env_file`, so the application process also holds the superuser password and every other value in the file;
- runs every container with Docker's default capabilities, a writable root file system and no process limit;
- defaults the image to `latest`, so `docker compose pull` can move an installation to a new release, migrations included, without the operator choosing it;
- gives the Caddy network IPv4 only. Docker then forwards IPv6 visitors to Caddy from the network's IPv4 gateway, so every IPv6 visitor has the same address for the rate limits and gets no country.

There is no released installation yet, so nothing has to be migrated.

## Decision

- **Two database roles.** The PostgreSQL image's superuser (`POSTGRES_USER`, `postgres` in `.env.example`) is used only for maintenance: backups, restores and the first initialisation. A shell script shipped with each release, `initdb/10-shortforge-role.sh`, is bind-mounted read-only into `/docker-entrypoint-initdb.d/` and runs once on an empty volume. It refuses an application role named like the superuser and a password that is not at least 32 hexadecimal characters (it goes into a connection URL), reads the password with psql's `\getenv` so it never appears in a process's arguments, creates `SHORTFORGE_DB_USER` with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, makes it the owner of `POSTGRES_DB`, and removes the right of every other role to connect to that database and to the maintenance database `postgres`. As owner the role runs the migrations at startup (0010, 0025) and reaches nothing outside its database. The application's `DATABASE_URL` is built from `SHORTFORGE_DB_USER` and `SHORTFORGE_DB_PASSWORD`.
- **Only the variables each service needs.** The application service lists its variables one by one (the eleven configuration variables, `DATABASE_URL` and `NODE_OPTIONS`); there is no `env_file`. The database service receives only its own variables. The importer's `YOURLS_MYSQL_URL` and `YOURLS_MYSQL_PASSWORD` reach a one-off container only when the operator passes them with `docker compose run -e NAME`.
- **Hardened containers.** Every service runs with `read_only: true` (with size-limited `tmpfs` where the program writes temporary files), `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` and a `pids_limit`. PostgreSQL gets back the five capabilities its entrypoint needs to prepare its directories and switch to its own user (`CHOWN`, `DAC_READ_SEARCH`, `FOWNER`, `SETGID`, `SETUID`); Caddy gets back `NET_BIND_SERVICE`. Caddy gets a memory limit of 128 MB, so the memory budget of 0010 holds for every service.
- **IPv6 on the Caddy network.** The `proxy` network of `compose.caddy.yaml` has IPv6 enabled with a fixed unique-local subnet, Caddy has a fixed IPv6 address next to its IPv4 one, and `TRUST_PROXY` names both. Docker then keeps the visitor's IPv6 address.
- **A pinned image version.** `compose.yaml` requires `SHORTFORGE_VERSION` (no default), and `.env.example` names the current release. Operators may add the image digest (`1.0.0@sha256:...`) to pin the exact image.

**What this changes in earlier decisions.**
- 0010 said deployment is "one Docker Compose file". The deployable set is now `compose.yaml` with the init script it mounts, plus the optional overrides (`compose.caddy.yaml`, the two importer overrides); `.env` is no longer passed whole to the application. Configuration is still environment variables only.
- 0022 listed the artefacts and published `latest`. The artefacts gain the init script and the importer overrides, all attached to each GitHub release; `latest` is still published, but no shipped file uses it.

## Alternatives considered

### Keep the superuser and rely on parameterised queries

Every query is parameterised, but one mistake would give an attacker the database container. The second role costs one short script.

### A migration role and a separate runtime role with data rights only

Stronger, because the running server could not change the schema. But migrations run at startup in the same process (0010), so the application would need two connection strings and the startup sequence two pools. The owner role confines the process to its own database, which is the risk that matters here.

### The init script inline in the Compose file

It keeps one file, but Compose's inline `configs` need `$$` escaping, their file mode is not applied outside Swarm, and a script the entrypoint sources instead of running changes the entrypoint's own shell options. A small read-only file is plain to read and review.

### Docker secrets files instead of environment variables

They keep passwords out of `docker inspect`, but they add a second configuration path, which 0010 rejected.

### Rootless Docker or user-namespace remapping

They are host settings that the operator chooses; the Compose files work with them.

## Consequences

- A database volume created before this decision has no application role; such pre-release volumes are recreated (`docker compose down -v`).
- Backups and restores use the superuser through `docker compose exec db`; the README gives the commands.
- An installation needs Docker Engine 27 or later with IPv6 support in the host's kernel, and Compose 2.24 or later. A host with IPv6 turned off in the kernel removes the IPv6 lines of `compose.caddy.yaml` and the IPv6 entry of `TRUST_PROXY`.
- Upgrading means changing `SHORTFORGE_VERSION`; a plain `docker compose pull` never changes the release.
- A program in a container that needs a writable path outside its volumes and `tmpfs` fails; CI's browser tests and a check through Caddy run on the hardened stack and find such a path.
