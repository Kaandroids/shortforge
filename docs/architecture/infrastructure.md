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
- **Client address:** the application trusts forwarding headers only from the proxies in `TRUST_PROXY`, which defaults to `none`: no proxy is trusted until it is set.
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
- **Release:** see _Releases_ below.
- **First release (one time):** after the first `v*` tag has published the image, make the GHCR package `shortforge` public and link it to the repository (package settings on GitHub), so that `docker compose pull` works without a login.
- **Upgrade:** set `SHORTFORGE_VERSION` in `.env` to the new image tag, run `docker compose pull`, then `docker compose up -d`. Migrations run at startup. An installation from before the application role existed (it connected as `POSTGRES_USER`) is recreated instead: back up with `pg_dump -U <old POSTGRES_USER>`, run `docker compose down -v`, set `POSTGRES_USER=postgres` and the new `SHORTFORGE_DB_*` variables (the old superuser name must not be reused as `SHORTFORGE_DB_USER`), start the stack, restore with `psql -U postgres` and reassign ownership to the application role (README, "Security of the deployment").
- **Roll back:** run the previous image tag. If the new version ran a migration, first restore the backup taken before the upgrade.
- **Back up:** `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump` under `umask 077` (the maintenance superuser), kept by the operator's own retention (README, "Backup and restore").
- **Restore:** `docker compose stop shortforge`, load the dump with `pg_restore --clean --if-exists --single-transaction` as the maintenance superuser, then `docker compose start shortforge` (README, "Backup and restore").

## Releases

A release is a `v*` tag on `main`, pushed by the maintainer. The release workflow (`.github/workflows/release.yml`) checks the image before anything is published ([ADR 0030](../adr/0030-image-scan-sbom-and-release-check.md)).

1. **Before tagging:** the release pull request sets the version in `package.json` and `SHORTFORGE_VERSION` in `.env.example`. Run the _Release check_ workflow (`release-check.yml`, by hand on the branch) to measure the candidate; it publishes nothing and keeps its results and SBOM as artifacts.
2. **On the reference machine** (a 2 GB VM; before the first release and whenever the memory budget changes): build the image and run `pnpm release:check --version <version> --image <image id> --out release-check`. The check uses ports 80 and 443 and the Docker project `sf-release`, and removes its containers and volumes at the end. Keep `release-check/result.md` as `reference-vm.md` for the release.
3. **Tag:** push `v<version>`. The job `verify` (read rights only) requires the tag to be on `main` and to equal both versions, builds the image once, runs the release check, scans the image with Grype, makes an SPDX SBOM with Syft, keeps the saved image and the release files, and gives the image ID and the SHA-256 of `SHA256SUMS` (computed over the release files) to `publish` as job outputs. The check fails the release when a redirect p95 at the server or through Caddy is 50 ms or more, when the server logged fewer request lines than 95 % of the redirects of the latency phase, when a request of its latency phase fails, when more than 1 % of the load phase's requests fail, when a container is killed for memory or restarts, when the test import's report differs from the generated data, or when the memory peaks of the application, the database, Caddy and the import add up to more than 1,536 MiB.
4. **Publish:** the job `publish`, in the environment `release`, refuses the release files unless `SHA256SUMS` has the SHA-256 `verify` gave and every file matches it, loads the saved image and refuses it unless its ID equals the one `verify` gave, pushes `<version>`, attaches a build provenance attestation to the pushed digest, then pushes `latest` for a version without `-`, attests `SHA256SUMS` the same way, and creates the GitHub release as a **draft**. The release notes hold the image reference with its digest and the release check table.
5. **Assets:** `compose.yaml`, `compose.caddy.yaml`, `compose.import.yaml`, `compose.import-network.yaml`, `Caddyfile`, `env.example` (`.env.example`), `10-shortforge-role.sh` (`initdb/10-shortforge-role.sh`), `sbom.spdx.json`, `release-check.json`, `release-check.md` and `SHA256SUMS` over all of them (the workflow's assets; the maintainer's files have `MAINTAINER-SHA256SUMS`, step 6). Asset names have no folders, and GitHub renames names that start with a dot. The README's quick start downloads these names and checks them with `sha256sum -c --ignore-missing SHA256SUMS`. The saved image is never an asset.
6. **Complete and publish the draft:** `reference-vm.md` (step 2) and `yourls-rehearsal.md` (the import from a stock YOURLS, by hand) belong to the release too. `SHA256SUMS` stays exactly as `verify` computed and `publish` checked it; it is never regenerated, replaced or uploaded again, and the quick start checks only it. The maintainer checksums the two files in a file of their own, `MAINTAINER-SHA256SUMS`, attaches all three and publishes the draft; immutable releases allow no change after that. From a folder holding the two files:

   ```sh
   v=<version>
   gh release download "v$v" --repo kaandroids/shortforge --dir "draft-v$v" && (cd "draft-v$v" && sha256sum -c SHA256SUMS) &&
   sha256sum reference-vm.md yourls-rehearsal.md > MAINTAINER-SHA256SUMS &&
   gh release upload "v$v" --repo kaandroids/shortforge reference-vm.md yourls-rehearsal.md MAINTAINER-SHA256SUMS &&
   gh release edit "v$v" --repo kaandroids/shortforge --draft=false
   ```

   The first command is a read-only check of the draft; the commands are chained with `&&`, so a failed check stops the upload and the publish. There is no `--clobber`: the upload fails rather than replace an asset the workflow made. `MAINTAINER-SHA256SUMS` is written by the maintainer, not the workflow, and no attestation covers it or the two files; anyone who wants to check the two files runs `sha256sum -c MAINTAINER-SHA256SUMS` next to them.

7. **Verify a release:** `gh attestation verify oci://ghcr.io/kaandroids/shortforge:<version> --repo kaandroids/shortforge` for the image, and `gh attestation verify SHA256SUMS --repo kaandroids/shortforge` in the folder of the downloaded files for `SHA256SUMS`.

**Repository settings** (kept by the maintainer; the workflows cannot create them):

- **Tag ruleset** on `refs/tags/v*`: only the maintainer may create these tags; updates and deletions are blocked.
- **Immutable releases** turned on: a published release's assets and tag cannot change.
- **Environment `release`**, limited to `v*` tags: the only place where a job may push images and write releases.
