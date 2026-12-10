---
id: 0010
status: accepted
date: 2026-12-01
features: [operations, redirect, accounts, importer]
supersedes: none
---
# Deployment is one Docker Compose file, configured by environment variables, with a token-protected first-run setup

## Context

Anyone must be able to self-host Shortforge with one `docker compose up`, configured by environment variables, with a first-run setup. The reference installation is one 2 GB virtual machine behind Caddy, which terminates TLS, and it uses no managed cloud services. In the PHP system this product replaces:
- configuration was a PHP file with defaults spread across the code;
- install and upgrade were web pages that anyone could open on a public install, and the upgrade could be replayed from a chosen version;
- maintenance mode was a file executed as code;
- redirects to HTTPS were built from the request's Host header;
- the visitor's country header from a CDN was trusted without checking where it came from;
- the product reported install details to the project's server.

## Decision

- **Images and services:** one image, `shortforge`, built from the repository. The compose file runs it with `postgres:17-alpine` on a named volume. The reference setup puts Caddy in front and ships an example `Caddyfile` and a compose override for it.
- **Configuration** is environment variables only, validated by a Zod schema at startup. An invalid or missing value stops the process with a clear message naming the variable. The variables:
  - `PUBLIC_URL` (required): the only source of the site's own address, scheme and host. It must be an origin without a path: Shortforge runs at the root of its own domain, and installs in a sub-folder are not supported. It is used for short URLs, the `Origin` check and the secure cookie choice.
  - `DATABASE_URL`;
  - `SITE_TIMEZONE`, `CLICK_RETENTION_DAYS`, `PUBLIC_STATS`, `ALLOW_DUPLICATE_URLS`, `KEYWORD_LENGTH`;
  - `TRUST_PROXY`, the addresses or ranges of trusted reverse proxies (default: the private ranges Docker networks use);
  - `CORS_ORIGINS`, `HOME_URL`, `LOG_LEVEL`.
  No secret has a default value, and there is no cookie key to configure, because session tokens are random.
- **Client address:** taken from `X-Forwarded-For` only when the request comes from a trusted proxy. No CDN country header is trusted.
- **First run:** while no user exists, the application generates a one-time setup token, prints it to its log and stores its hash. `/admin` then shows the setup form, which needs that token, the first username and password, and the site name. The token is deleted once setup completes, and the form is then gone.
- **Migrations** run automatically at startup (see the data integrity decision). There is no install page, no upgrade page and no maintenance mode. An upgrade is pulling a newer image and restarting.
- **Operator commands** run in the container: `shortforge user:reset-password`, `shortforge import-yourls` and `shortforge migrate`.
- **No reporting:** the product sends nothing to the project or any third party. There is no update check.
- **Memory budget** for the 2 GB machine:
  - the application container is limited to 512 MB, with the Node heap capped at 384 MB (`--max-old-space-size`);
  - PostgreSQL is limited to 512 MB, with `shared_buffers` set to 128 MB;
  - this leaves room for Caddy, the operating system, and a one-off importer run beside the server.
  Password hashing uses fixed Argon2id parameters (19 MiB, 2 iterations), and the login rate limit bounds how many hashes run at once.
- **Log rotation:** the compose file sets Docker's log rotation for both services (`max-size` 10 MB, 3 files), so logs do not grow without bound.

## Alternatives considered

### A config file mounted into the container

This is a second configuration path beside the environment. Environment variables are what Compose and every container host support directly.

### An unprotected first-run page, as in many self-hosted apps

Whoever reaches a fresh instance first would own it. The token in the log proves access to the server.

### A web-based upgrade and maintenance mode

Container restarts with migrations at startup make both unnecessary.

## Consequences

- Changing a setting means changing the environment and restarting. There is no settings screen for operational values; the site name is editable in the interface.
- Behind a proxy not in `TRUST_PROXY`, every visitor appears with the proxy's address. The setup guide covers this, and the health endpoint reports the address it sees.
- Operators lose the update notice. Release notes and the image tag tell them.
