---
id: 0006
status: accepted
date: 2026-12-01
features: [api, links, stats, accounts]
supersedes: none
---
# A versioned JSON REST API with per-user API keys and a generated OpenAPI description

## Context

Users of the PHP system rely on an API to shorten links, expand them and read statistics. That API had several problems:
- it took usernames and passwords, or a never-expiring signature, in the query string;
- it answered in JSON, JSONP, XML or plain text, with success and error markers that differed from action to action;
- it had no description beyond a readme;
- it returned the IP address of whoever created a link.

No external client needs that API's exact format kept, and plugin-defined API actions are not carried over.

## Decision

- **Endpoints:** the API lives under `/api/v1` and speaks JSON only. It has resource endpoints for links (create, list with search, filter, sort and bounded pagination, get, update, delete, expand by keyword or full short URL), for statistics (per link and overall) and for the caller's account.
- **Authentication:** the browser uses its session; programs use an API key in `Authorization: Bearer <key>`.
- **API keys** belong to one user and have a name and a creation date. They record a last-used time and can be revoked. A key is a random 256-bit value with a recognisable `sf_` prefix. It is shown once, and only its SHA-256 hash is stored. Keys in URLs are not accepted. Keys cannot manage keys, passwords or users (see the accounts decision).
- **Public routes:** every API route needs a session or a key, except these:
  - `POST /api/v1/session`, to sign in;
  - the first-run setup routes, which work only while no user exists and need the setup token;
  - `GET /api/v1/site`, the site name for the login and public pages;
  - `GET /api/v1/openapi.json`;
  - `GET /api/v1/public/stats/{keyword}`, the figures of the public statistics page. It answers 404 when public statistics are turned off.
  These routes have a per-address rate limit (see the rate-limit decision).
- **Errors** use Problem Details (RFC 9457): `application/problem+json` with `type`, `title`, `status`, `detail` and, for validation errors, a list of invalid fields. Every endpoint uses the same success and error shapes, and rate-limited calls get 429 in the same format.
- **Description:** the OpenAPI 3.1 document is generated from the same Zod schemas that validate requests. It is served at `/api/v1/openapi.json`, with a readable reference page in the admin interface.
- **Cross-origin access:** CORS headers are off by default. An operator can allow listed origins by an environment variable. JSONP is not offered.
- **Personal data:** the API never returns IP addresses, because none are stored.

## Alternatives considered

### Keep the YOURLS API (`yourls-api.php?action=...`) for drop-in compatibility

No client needs it, and keeping it would carry over its inconsistent formats and credentials in URLs. A compatibility shim can be added later if users ask.

### GraphQL

This is more machinery than a handful of resources needs, and it is harder to describe for simple scripts.

### Hand-written OpenAPI file

It would drift from the code. Generating it from the validation schemas keeps one source.

## Consequences

- Scripts and tools written for YOURLS must be changed to the new endpoints and to bearer keys. The importer documentation lists the mapping.
- Browser extensions on other origins need the operator to allow their origin.
- Adding an endpoint means adding its Zod schemas, which the OpenAPI document and the client then pick up.
