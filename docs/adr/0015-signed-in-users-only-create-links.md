---
id: 0015
status: accepted
date: 2026-12-01
features: [links, api, accounts]
supersedes: none
---
# Only signed-in users and API keys create links

## Context

YOURLS can run as a "public" install where anyone can shorten URLs, either through a public page or the API without credentials. An open shortener attracts spam and malware links, and needs abuse handling, reporting and blocklists. That is too much for a showcase project, and the product must not offer a public shortening page for anonymous visitors.

## Decision

Links are created, edited and deleted only by signed-in users or with an API key. There is no anonymous shortening page. Anonymous API access is limited to the few read-only and sign-in routes the API decision lists: sign-in, first-run setup, site name, OpenAPI document and public statistics figures. None of them creates or changes a link. The only things open to anonymous visitors are:
- redirects;
- public statistics pages, which can be turned off;
- `robots.txt`, the favicon and the health endpoint.

## Alternatives considered

### A public page with a CAPTCHA and rate limits

This still needs moderation and blocklists to avoid hosting abuse, and a CAPTCHA would bring a third-party service.

### A per-install switch to allow anonymous shortening

It doubles the paths to test and secure for a mode the product does not want to encourage.

## Consequences

- Sites that used YOURLS as a public shortener cannot do so with Shortforge.
- Every link has a known creator when it is created, which simplifies auditing. If that user is later deleted, the link stays and its creator becomes empty.
