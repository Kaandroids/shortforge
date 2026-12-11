---
id: 0026
status: proposed
date: 2026-12-11
features: [accounts, api]
supersedes: none
---
# Sign-in is limited per address and per canonical username, and password hashing runs at most two at a time

## Context

The accounts decision requires a sign-in limit per client address and per username, and the rate-limit decision sets it at 10 attempts per 15 minutes each, kept in memory. The configuration decision fixes Argon2id at 19 MiB and 2 iterations, and expects the sign-in limit to bound how many hashes run at once inside a 512 MB container.

Three facts make those limits weaker than they look:
- **Counters can be evicted.** The in-memory store of `@fastify/rate-limit` is a least-recently-used map of fixed size. An attacker who makes enough new keys evicts the counter of the username they attack, and that username gets a fresh window.
- **Variants make new keys.** Usernames are stored in lower case and looked up without regard to case. If the counter were keyed by the raw input, `Alice`, `ALICE` and `alice ` would each get their own 10 attempts.
- **Rate limits do not bound concurrency.** They count attempts over time. Many addresses at once can still start many Argon2id verifications together, each taking 19 MiB. The verifications also run on libuv's four threads, which file reads and DNS lookups share.

A wrong current password on the password change must count toward the same per-username limit.

## Decision

- **Per address.** `POST /api/v1/session` carries a route limit of 10 per 15 minutes keyed by the client address, as the API framework resolves it: through `TRUST_PROXY`, with IPv6 grouped by /64. It runs before body validation, so malformed attempts count too.
- **Per canonical username.**
  - After validation, the handler counts the attempt under the canonical username: the lower-case form of a name that matches the username rule, which is exactly how it would be stored.
  - A name that cannot exist creates no counter. It is still counted per address, and still costs a dummy verification.
  - Every sign-in attempt counts, successful ones included.
  - The password change uses the same counter. It checks the counter before verifying the current password, and counts only a wrong one.
  - The store of this counter holds 50,000 entries.
- **Hashing gate.** Every Argon2id hash and verification in the process passes one gate. At most 2 run at once and at most 32 wait, in arrival order. A request that finds the queue full gets 503 `unavailable`.
- **Unknown users** are verified against a dummy hash computed once per process with the same parameters. A wrong password and an unknown username therefore cost the same work and get the same answer.

## Alternatives considered

### Per-username limit only, keyed by the raw input

This is simpler, but case variants multiply the attempts, and one address can make any number of keys to evict a counter.

### Counters in PostgreSQL

They would survive restarts and could not be evicted. But they add writes to every sign-in, and the rate-limit decision rejected them for one instance.

### A global sign-in limit across all addresses

This bounds everything at once, but anyone could then lock every user out by spending that budget.

### An additional limit per IPv6 /48

This makes evicting counters with a large IPv6 allocation much harder, but it adds a second address limiter that the rate-limit decision does not list. It remains available if logs show such attacks.

### No gate: rely on libuv's four threads

This needs no code, but up to 4 × 19 MiB would be allocated at once, and hashing would occupy every thread that file serving and DNS lookups also use.

## Consequences

- At most 2 × 19 MiB is used for hashing at any moment, whatever the load. A burst of more than 34 concurrent sign-ins gets 503 for the excess, instead of queueing memory.
- Evicting one username's counter takes 50,000 fresh valid-looking names. Because each also costs an attempt from an address limited to 10 per 15 minutes, that means 5,000 address windows (IPv4 addresses or IPv6 /64s) per eviction.
- **Residual risk:** an attacker holding a large IPv6 allocation, such as a /48 with 65,536 /64s, can still evict counters and gain some extra guesses per window. Passwords of at least 12 characters keep this impractical. The /48 limit above is the remedy if needed.
- Anyone can lock a single username for up to 15 minutes with 10 wrong attempts, as the rate-limit decision accepts. The operator's reset command still works.
- The username counter's store uses at most about 12 MB of memory.
- Counters reset on restart, as for every in-memory limit.
