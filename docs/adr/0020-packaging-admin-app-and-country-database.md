---
id: 0020
status: accepted
date: 2026-12-10
features: [operations, links, stats]
supersedes: none
---
# The server serves the built admin app, and the country database is fetched at build time with a pinned checksum

## Context

Shortforge runs as one process in one image, started with Docker Compose on a small machine, and must make no third-party calls at run time. Two packaging questions are left open by the earlier decisions:
- how the built React admin app reaches the browser;
- how the bundled country database, the DB-IP "IP to Country Lite" file (licensed CC BY 4.0 and published monthly), gets into the image.

## Decision

- **Admin app:** Fastify serves the Vite build of the admin app as static files under `/admin`, with a fallback to `index.html` for client-side routes. The public statistics page shell at `/{keyword}+` is served the same way. There is no separate web server or container for static files.
- **Country database:** a small script in the repository downloads the country database for a pinned month from DB-IP and checks it against a SHA-256 checksum committed next to the pin. It runs in a stage of the Docker build, and the file is copied into the final image. The attribution and the database date appear on the about page and in the third-party notices. Updating the database means changing the pin and checksum in a pull request. Tests use a small fixture file and never download.

## Alternatives considered

### A separate static-file container (Caddy or nginx) for the admin app

This adds a moving part to the compose file and a second place to set security headers, for files the application can serve itself at this load.

### Committing the country database to the repository

The file is tens of megabytes and changes monthly, so the repository would grow with every update.

### Downloading the database when the container starts

It breaks the rule that the running product makes no third-party calls, and it fails offline.

## Consequences

- One container holds everything. The security headers and the Content Security Policy apply to the admin app without extra configuration.
- Image builds need network access to DB-IP once per pinned version. A failed checksum fails the build instead of shipping an unexpected file.
- The geolocation data ages until the pin is updated. The about page shows its date.
