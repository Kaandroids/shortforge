---
id: 0019
status: accepted
date: 2026-12-10
features: [operations, api, accounts, links, stats, redirect, importer]
supersedes: none
---
# Build order: foundation, accounts, links, redirects with statistics, importer

## Context

Shortforge is built by one developer with AI agents and replaces YOURLS in one switch: there is no old system to keep serving parts of the traffic. Every module depends on the shared foundation: configuration, database and migrations, logging, error handling, the API framework. Creating links needs a signed-in user. Redirects need links, and recording a click needs the statistics data model. The importer writes through the links and statistics modules. The first release must stay small. QR codes, the browser, operating system and device breakdown, the combined figures for links sharing a long URL, the API reference page, title preview and the theme switch come after it.

## Decision

The work is built in this order, each step a milestone with its own tests:

1. **Foundation:** the repository skeleton, the Docker image and Compose file, configuration, the database and migrations, logging, errors, security headers, the health endpoint, the API framework and CI.
2. **Accounts and setup:** users, sessions, sign-in, the first-run setup, API keys, user management, and the admin shell.
3. **Links:** the link rules, the API and the admin screens, the quick-shorten page and the bookmarklet.
4. **Redirects and statistics:** the click data model, redirects that record clicks, the admin and public statistics, and retention.
5. **Importer and release:** the YOURLS importer, latency and memory checks on the reference machine size, and the release documentation.

The first release is all five. The additions come as a later milestone. Each module is built vertically, with its routes, rules, screen and tests in the same change, never as a database layer first and a user interface later.

## Alternatives considered

### Redirects first, links managed only through the API at first

A working redirect early is attractive, but without accounts every endpoint would be built open and secured later. That reverses the security model, and the shortcut gets forgotten.

### Layer by layer (all tables, then all endpoints, then all screens)

Nothing is usable until the end, and mistakes in the data model surface late.

## Consequences

- A usable admin (sign in, create links) exists after the third milestone, before any redirect works.
- Statistics and redirects ship together, so no click is recorded in a shape that later changes.
- The importer is built last, against the finished links and statistics interfaces.
