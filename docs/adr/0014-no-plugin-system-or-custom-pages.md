---
id: 0014
status: accepted
date: 2026-12-01
features: [redirect, links, api, operations]
supersedes: none
---
# There is no plugin system and no custom server-side pages

## Context

YOURLS, which this product rewrites, lets site owners drop PHP plugins into a folder. Those plugins hook into almost every step through actions and filters, can add admin pages and API actions, and can replace the redirect. YOURLS also serves custom PHP pages from a folder at short-URL paths. This extensibility caused many of its risks:
- plugins run with full rights;
- a failing plugin can break every request;
- activation can be triggered with a crafted path;
- custom pages leak error details.

Shortforge has no compatibility requirement with YOURLS plugins, is written in TypeScript, and is meant to stay simple.

## Decision

Shortforge has no plugin system, no hook API, no plugin admin screen and no folder of custom server-side pages. The behaviour that YOURLS shipped as bundled sample plugins is handled as follows:
- random keywords are built in, as the keyword setting;
- hyphens are always allowed in keywords;
- the toolbar frame, the random background and the sample admin page are not carried over.

Extension happens by changing the code, which is MIT licensed, or through the API.

## Alternatives considered

### A TypeScript plugin API with hooks at the same points

It would be a large public contract to design, document and keep stable, for a showcase with no known plugin authors.

### Webhooks for events (link created, click recorded)

These are useful, simpler than plugins, and can be added later if users ask.

## Consequences

- YOURLS users who depend on plugins must check whether Shortforge covers their need before switching. The importer documentation lists which bundled plugin behaviours exist.
- Every behaviour is in the code base, which keeps testing and security review complete.
