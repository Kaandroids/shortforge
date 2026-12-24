---
id: 0026
status: accepted
date: 2026-12-11
features: [accounts, api, operations]
supersedes: none
---
# Sign-in is limited per address, per IPv6 /48 and per canonical username, and password hashing runs at most two at a time

## Context

The accounts decision requires a sign-in limit per client address and per username, and the rate-limit decision sets it at 10 attempts per 15 minutes each, kept in memory. The configuration decision fixes Argon2id at 19 MiB and 2 iterations, and expects the sign-in limit to bound how many hashes run at once inside a 512 MB container.

Four facts make those limits weaker than they look:
- **Counters can be evicted.** In-memory counters live in a map of fixed size that drops its least recently used entries. An attacker who makes enough new keys evicts the counter of the username they attack, and that username gets a fresh window.
- **Variants make new keys.** Usernames are stored in lower case and looked up without regard to case. If the counter were keyed by the raw input, `Alice`, `ALICE` and `alice` would each get their own 10 attempts.
- **IPv6 makes addresses cheap.** Addresses are counted per IPv6 /64, but one site usually holds a /48, which contains 65,536 /64 networks.
- **Rate limits do not bound concurrency.** They count attempts over time. Many addresses at once can still start many Argon2id verifications together, each taking 19 MiB. The verifications also run on libuv's four threads, which file reads and DNS lookups share.

The client address is only as good as the proxy configuration. With `TRUST_PROXY` listing more than the real proxy, a client can choose its own address in `X-Forwarded-For`.

A wrong current password must count toward the same per-username limit, both when a user changes their password and when they confirm a sensitive action with it.

## Decision

- **Per address.** `POST /api/v1/session` carries a route limit of 10 per 15 minutes, keyed by the client address as the API framework resolves it: through `TRUST_PROXY`, with IPv6 grouped by /64.
- **Per IPv6 /48.** The same route carries a limit of 100 per 15 minutes, keyed by the IPv6 /48 (for IPv4, by the address, where the per-address limit binds first). No per-IPv4-/24 limit is added.
- **When the route limits count.** Both run before body validation, so attempts with a schema-invalid body count. Requests refused while the body is parsed (wrong content type, oversized or malformed JSON) are not counted by them; those cost no hash.
- **Per canonical username.**
  - After validation, the handler counts the attempt under the canonical username: the lower-case form of a name that matches the username rule, which is exactly how it would be stored.
  - A name that cannot exist creates no counter. It is still counted per address and per network, and still costs a dummy verification.
  - Every sign-in attempt counts, successful ones included.
  - The password change and the actions that ask for the current password use the same counter. They count every attempt before verifying, and give the attempt back when the password is correct.
  - The counter uses a store of our own, kept in memory: a least-recently-used map with a fixed 15-minute window and 50,000 entries.
- **Hashing gate.** Every Argon2id hash and verification in the process passes one gate. At most 2 run at once and at most 32 wait, in arrival order. A request that finds the queue full gets 503 `unavailable`. The queue has one lane.
- **Unknown users** are verified against a dummy hash computed once per process with the same parameters. A wrong password and an unknown username therefore cost the same work and get the same answer.
- **Proxy trust is a precondition.** These limits assume that `TRUST_PROXY` lists only the real reverse proxy. The README's quick start says to set it, and the application logs a warning at startup while it is unset (until ADR 0032 the default trusted every private range; it now trusts none).

## Alternatives considered

### Per-username limit only, keyed by the raw input

This is simpler, but case variants multiply the attempts, and one address can make any number of keys to evict a counter.

### Counters in PostgreSQL

They would survive restarts and could not be evicted. But they add writes to every sign-in, and the rate-limit decision rejected them for one instance.

### A global sign-in limit across all addresses

This bounds everything at once, but anyone could then lock every user out by spending that budget.

### A per-IPv4-/24 limit as well

IPv4 addresses are scarce and often shared behind carrier NAT; a /24 limit would block unrelated people more often than it stops an attacker, and the per-address limit already binds.

### Serving existing usernames first in the hashing queue

This would keep sign-ins of real users moving during a flood of guesses at unknown names. But the waiting time would then tell an observer whether a username exists, which the dummy verification is meant to hide. One lane keeps the timing equal.

### No gate: rely on libuv's four threads

This needs no code, but up to 4 × 19 MiB would be allocated at once, and hashing would occupy every thread that file serving and DNS lookups also use.

## Consequences

- **Memory.** At most 2 × 19 MiB is used for hashing at any moment, whatever the load. A burst of more than 34 concurrent password checks gets 503 for the excess, instead of queueing memory.
- **The cost of evicting a counter.** It takes 50,000 fresh valid-looking names. Each also costs an attempt from an address limited to 10, and a /48 limited to 100, per 15 minutes. That means 5,000 address windows per eviction, and with IPv6, 500 different /48 networks.
- **Residual risk of guessing.** An attacker with very many networks can still evict counters and gain some extra guesses per window. Passwords of at least 12 characters keep this impractical.
- **Residual risk of denial of service.**
  - Anyone can lock a single username for up to 15 minutes with 10 wrong attempts, as the rate-limit decision accepts.
  - A flood from many networks can keep the hashing queue full, so that sign-ins and password checks get 503 while it lasts.
  - Neither exposes data, and the operator's reset command still works.
- **Eviction is not slowed by the gate.** A sign-in counts its username before it reaches the hashing gate, so a request that then ends in 503 has still made or refreshed a username entry. A flood that fills the queue therefore evicts counters as fast as it can send requests, within the address and network limits.
- **A partly used counter shows recent activity.** The counter of a username is also a mark of sign-in attempts in the last 15 minutes. It is held in memory and never logged or returned; only the 429 of a full counter is visible, and it is the same for names that exist and names that do not.
- **Misconfigured proxy trust** defeats the per-address and per-network limits: forged `X-Forwarded-For` values give every request a new address. The startup warning and the README make this visible; the per-username limit still holds.
- **Store size.** The username store uses at most about 12 MB of memory.
- **Restarts.** Counters reset on restart, as for every in-memory limit.
- Amendment after the pre-release security review: counting every sign-in, successful ones included, and sharing the counter with the password checks let one address lock any username out of sign-in and out of the re-authenticated actions indefinitely, by sending 10 wrong attempts every 15 minutes. Two changes, with the limits, the window and the store size unchanged:
  - **Only wrong passwords use the per-username budget.** Sign-in counts the attempt before any lookup or hash, as before, and gives it back when the password is correct, as the password checks already did. A full hashing queue (503) gives it back too.
  - **A full counter does not refuse a clean network.** A second in-memory store (15-minute fixed window, 50,000 entries, keyed by the network as the per-network limit is: an IPv4 address, an IPv6 /48) marks the networks that sent a wrong password, to sign-in or to a password check. When a username's counter is full, an attempt from a network without a mark is still verified: a correct password signs in, or allows the action. The network is marked before verifying and the mark is given back for a correct password, so parallel attempts from one network get at most one verification. A wrong password over the full counter gets the same 429 Problem with `Retry-After` as an attempt refused at that moment. An attempt from a marked network is refused before any lookup or hash, as before. Marks are per network, not per address, because one IPv6 /48 holds 65,536 /64s, each a different address.
  - **The overflow is capped per username.** A third store, `LOGIN_OVERFLOW_PER_USERNAME` (10 per 15 minutes, 50,000 entries, keyed like the username counter), counts the attempts verified past a full username counter. When it is used up too, every attempt on the username is refused before verifying with the same 429, whatever its network. A correct password gives its overflow attempt back, so the owner still gets in from a clean network while the overflow lasts.
  - **Give-backs stay in their window.** Each counter remembers the window an attempt was counted in, and a give-back only applies while that window is still current, so an attempt that is settled after its window ended cannot lower the next window's count.
  - **Residual risk of guessing.** At most 10 wrong passwords fill a username's counter and at most 10 more are verified past it, so at most 20 guesses per username are verified per 15-minute window, whatever the number of addresses or networks; this holds for sign-in and for the password checks of a stolen session, which have no per-address limit. Passwords of at least 12 characters keep that impractical. Evicting a network's mark takes 50,000 marked networks, each spending one wrong attempt, and still meets the overflow cap.
  - **Residual risk of denial of service.** A full counter refuses only the networks that sent wrong passwords in the window, until the overflow is used up too; then the username is refused everywhere until the window ends. Using up both takes 20 wrong passwords from at least 11 networks per window, and blocks for at most 15 minutes at a time. An owner who mistypes their password while someone else keeps the counter full waits up to 15 minutes, or signs in from another network.
  - **Timing.** A wrong attempt over a full counter is verified, so it waits in the hashing gate and answers more slowly than one refused before verifying; the slower answer only tells a client that its own network has no mark and the overflow has room. Its body and headers are the same.
