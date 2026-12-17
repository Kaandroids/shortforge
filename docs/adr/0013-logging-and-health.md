---
id: 0013
status: superseded-by-0031
date: 2026-12-01
features: [operations, accounts, links, redirect]
supersedes: none
---
# Observability is structured logs to stdout and a health endpoint

## Context

A self-hoster on one small machine needs to see whether the product works and what went wrong, without running a monitoring stack. The PHP system this product replaces had a debug mode that printed its log, including connection details and SQL, into pages that visitors saw. It recorded nothing about logins or changes to links. Personal data must not leak into logs: no IP addresses are stored anywhere.

## Decision

- **Request logs:** the application logs JSON lines to stdout through Fastify's pino logger. Each request gets an id, which is also returned in the `X-Request-Id` header and in error responses. Request logs record the method, the route pattern (not the full URL with query), the status and the duration. They never record client addresses, user agents, cookies, authorization headers or long URLs.
- **Audit events:** successful logins, logouts, user and API key changes, link creation, edits and deletions, and imports are logged as audit events at level `info`. Each event names the acting user by id and username. A failed login is logged without the submitted username, because a mistyped password often lands in that field.
- **Health:** `GET /healthz` answers 200 with the version and a database check, or 503 when the database cannot be reached. Docker's health check uses it. The answer also shows the caller the client address the application resolved for that request. That lets an operator check the trusted-proxy setting. The address is never logged or stored.
- **Log level:** `LOG_LEVEL` sets the level. No log output ever reaches an HTTP response.

## Alternatives considered

### Prometheus metrics and dashboards

Useful at scale, but this means another service to run and secure for a few thousand redirects a day. They can be added later behind a flag.

### Store audit events in the database with a screen

More useful to read, but more to build. Logs collected by Docker cover the need for now.

## Consequences

- Operators read logs with `docker compose logs`. Audit events contain usernames, which are personal data. The compose file rotates logs, and the README tells operators how long rotated logs are kept and how to erase a user's traces. No IP address, user agent or long URL is ever logged.
- Debugging a visitor's problem relies on the request id they see on the error page.
