---
id: 0011
status: accepted
date: 2026-12-01
features: [accounts, links, api, operations]
supersedes: none
---
# Rate limits are built in and kept in memory

## Context

Protections must be simple and built in, with no extra services. In the PHP system this product replaces:
- login attempts were unlimited;
- the API had no limit;
- link creation had a per-address delay that ended the request with an HTML page, and whose settings were undocumented.

The product runs as one process.

## Decision

Shortforge uses `@fastify/rate-limit` with its default in-memory store, keyed by the client address as resolved through the trusted proxy, and by the API key where one is used. The limits:

| Route | Limit |
|---|---|
| Login | 10 attempts per 15 minutes per address, and per username |
| First-run setup | 10 attempts per 15 minutes per address |
| Link creation | 60 per minute per user or key |
| Other API calls | 600 per minute per key or session |

API routes open without credentials (sign-in, the public statistics figures, the site name, the OpenAPI document, setup) are limited to 120 calls per minute per address. Sign-in and the setup form also keep their own attempt limits above. Redirects and the statistics page shell are not limited. When a limit is reached, the caller gets HTTP 429 with a `Retry-After` header and a Problem Details body. The limits are constants in the code, documented in the README. They are not configuration, until someone needs to change them.

## Alternatives considered

### Redis-backed limits

These would survive restarts and be shared across instances, but they need a service the product does not otherwise need.

### Limits in PostgreSQL

This would add a write to every limited request, for little gain at one instance.

### Leave rate limiting to the reverse proxy

Caddy needs a third-party module for rate limiting, and self-hosters would have to configure it.

## Consequences

- Counters reset when the process restarts. An attacker gains at most one extra window per restart.
- Several instances would each keep their own counters. Running several instances is not supported anyway.
- Misconfigured trusted proxies make all visitors share one counter. The configuration decision covers how the client address is resolved.
