---
id: 0002
status: accepted
date: 2026-12-01
features: [redirect, links, stats, api, accounts, operations, importer]
supersedes: none
---
# One application process and one PostgreSQL database

## Context

Shortforge is a showcase project maintained by one developer with AI agents, on a low budget. It is self-hosted with one `docker compose up` on a small virtual machine with 2 GB of RAM, behind a TLS-terminating reverse proxy, and it uses no managed cloud services. The load is low, a few thousand redirects a day. Protections such as rate limiting must work without extra services.

## Decision

Shortforge is a modular monolith. One Node.js process serves everything:
- the redirects;
- the public statistics pages;
- the JSON API;
- the built single-page admin interface;
- the in-process background tasks (data retention).

It uses one PostgreSQL database and no other store: no Redis, no queue, no search engine. The code is split into modules by feature (`redirect`, `links`, `stats`, `api`, `accounts`, `operations`, `importer`). A module calls another only through that module's exported functions, never through its tables.

## Alternatives considered

### Separate services (redirect service, admin API, worker)

This would add network hops, deployment units and failure modes that the load does not need, and it would cost memory on the 2 GB machine.

### Serverless functions with a managed database

This is ruled out because the product must not depend on managed cloud services and must run anywhere with Docker.

## Consequences

- The compose file has two services, the application and PostgreSQL. The reference deployment adds Caddy in front.
- In-memory state, such as rate-limit counters, is per process and is lost on restart. That is acceptable for a single instance.
- Running several application instances is not supported without changing the rate limiter and the background tasks. This is a known limit, not a goal.
- Module boundaries are kept by convention and by lint rules on imports, not by the network.
