---
id: 0031
status: accepted
date: 2026-12-17
features: [operations, accounts, links, redirect, importer]
supersedes: 0013
---
# Observability is structured logs and a health endpoint; the server logs to stdout, operator commands log to stderr

## Context

The logging decision (0013) sends every log line to stdout. That fits the server, whose stdout Docker collects. The operator commands of the first release (`shortforge migrate`, `user:reset-password`, `import-yourls`) also print a result for a person or a script: the names of the migrations applied, a confirmation, the import report. If their log lines and audit events went to stdout too, the result could not be piped or read without JSON lines mixed into it. A one-off container started with `docker compose run --rm` is removed with its log, so an operator who wants to keep the audit events of a command has to capture them from the terminal. This decision restates 0013 and adds where the commands write, so it supersedes 0013.

## Decision

- **Request logs:** the server logs JSON lines to stdout through Fastify's pino logger. Each request gets an id, which is also returned in the `X-Request-Id` header and in error responses. Request logs record the method, the route pattern (not the full URL with query), the status and the duration. They never record client addresses, user agents, cookies, authorization headers or long URLs.
- **Audit events:** successful logins, logouts, user and API key changes, link creation, edits and deletions, password resets by the operator, and imports are logged as audit events at level `info`. Each event names the acting user by id and username. A failed login is logged without the submitted username, because a mistyped password often lands in that field.
- **Operator commands** write their log lines and audit events, as the same JSON lines, to stderr, and keep stdout for their result. Their human messages and progress lines also go to stderr. The README shows how to append stderr to an operator audit file while it still shows in the terminal.
- **Error details:** a logged error keeps its class, code and stack; the message is dropped whenever it can hold SQL, data, a user name, a host name or an address (database, MySQL driver, network and TLS errors), at every level of its causes.
- **Health:** `GET /healthz` answers 200 with the version and a database check, or 503 when the database cannot be reached. Docker's health check uses it. The answer also shows the caller the client address the application resolved for that request, so an operator can check the trusted-proxy setting. The address is never logged or stored.
- **Log level:** `LOG_LEVEL` sets the level for the server and the commands. No log output ever reaches an HTTP response.

## Alternatives considered

### Prometheus metrics and dashboards

Useful at scale, but another service to run and secure for a few thousand redirects a day. They can be added later behind a flag.

### Store audit events in the database with a screen

More useful to read, but more to build. Logs collected by Docker, and the operator's file for commands, cover the need for now.

### Commands log to stdout like the server

One rule for everything, but the command's result and its log lines would be mixed, and a report could not be saved cleanly.

### Commands write audit events into the server's log

The server's log is the right archive, but a one-off container cannot write into another container's log without a shared file or a network logger, which the deployment does not have.

## Consequences

- Operators read the server's logs with `docker compose logs`. Audit events contain usernames, which are personal data; the Compose file rotates logs, and the README tells operators how long rotated logs are kept and how to erase a user's traces.
- The audit events of operator commands live only where the operator keeps them (the README suggests an `operator-audit.log` file with restricted permissions).
- Debugging a visitor's problem relies on the request id they see on the error page.
