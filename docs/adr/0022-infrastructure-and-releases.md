---
id: 0022
status: proposed
date: 2026-12-10
features: [operations]
supersedes: none
---
# No cloud infrastructure: operators run Compose behind Caddy, and CI publishes images on version tags

## Context

Shortforge is a public open source project that anyone can self-host, and it uses no managed cloud services. The reference installation is one small virtual machine with 2 GB of RAM, running Docker Compose behind Caddy for TLS. The maintainer deploys the showcase instance by hand. The project needs a way for self-hosters to get a ready image, and nothing in the project's own tooling should deploy anywhere.

## Decision

- **No cloud resources:** the project defines no cloud resources and has no infrastructure-as-code. The deployable artefacts are:
  - the Docker image;
  - `compose.yaml` (application and PostgreSQL, with memory limits, log rotation and health checks);
  - `compose.dev.yaml` (builds the image from source and publishes PostgreSQL on the loopback, for development and CI);
  - `compose.caddy.yaml` with an example `Caddyfile` for TLS on the operator's domain;
  - `.env.example`.
- **Images:** CI builds the image on every pull request. When a version tag `v*` is pushed, a release workflow publishes it to the GitHub Container Registry as `ghcr.io/kaandroids/shortforge`, tagged with the version and `latest`. It uses the workflow's own token, with no other secret.
- **Deployment:** nothing deploys automatically. An operator pulls the image or the tag, sets the environment and runs `docker compose up`. Migrations run at startup. Rolling back means running the previous image tag, after restoring the database backup if a migration was not backward compatible.
- **Environments:**
  - development: Compose locally;
  - CI: ephemeral Compose stacks per run;
  - every installation, including the showcase, is operated by its owner.

## Alternatives considered

### Terraform for a reference VM at a cloud provider

It would tie the project to one provider and add state and credentials, for a single machine the maintainer sets up once.

### Continuous deployment of the showcase instance from CI

It needs a deploy key and server access in CI, which the maintainer does not want for a showcase.

### Publishing images to Docker Hub

It needs a separate account and token. The GitHub Container Registry works with the repository's built-in token.

## Consequences

- Self-hosters get a pinned, versioned image without building it.
- No cloud account, state file or deploy secret exists anywhere in the project.
- Operators are responsible for backups (`pg_dump`, documented in the README), updates and their own TLS domain.
