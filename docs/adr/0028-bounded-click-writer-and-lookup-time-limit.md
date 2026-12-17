---
id: 0028
status: accepted
date: 2026-12-14
features: [redirect, stats, operations]
supersedes: none
---
# Clicks are written by a bounded background writer that drains on shutdown, and the redirect lookup has a time limit

## Context

The redirect decision says that a redirect answers `302` after one lookup by the unique keyword index, that the click is recorded after the response is sent in one transaction (event, daily count, link total), that the redirect never waits for that write, and that clicks are not queued in memory and batch-written. It does not say how many click writes may run at once, what happens when the database is slow, or what happens to writes still running when the process stops.

The facts that make this matter:
- **One pool for everything.** The process has one PostgreSQL pool of 10 connections, shared by redirects, the API, the admin app and the daily tasks. A pool client is waited for at most 2 seconds; then the request fails as "database unavailable".
- **Fire-and-forget is unbounded.** If every redirect starts its own click transaction without a limit, a burst of visits (a link posted on a busy site, a crawler) or a slow database makes the writes take every pool connection. The lookups of the next redirects then wait for a client and fail with a 503, although the database could still answer reads. The click writes would hurt the redirects they are meant to stay out of.
- **A lookup can hang.** A query on a database that accepts the connection but does not answer keeps the visitor waiting until the request timeout of 30 seconds.
- **Shutdown closes the pool.** On `SIGTERM` the server stops accepting requests, waits for the requests in flight, then closes the pool. A click write started after a response may still be running, and is cut when the pool closes.
- **Load.** The target is a few thousand redirects a day and a redirect under 50 ms at the server (p95) on a 2 GB machine. A click transaction is five short round trips on the same machine.

## Decision

- **A click is a small job.** After the `302` has been sent, the redirect reduces the client address, user agent and referrer to the coarse click fields at once (the statistics decision), and builds a job of the link id, the keyword, the time of the request and those fields. The raw values never leave the request.
- **At most 4 click transactions at once.** One writer per process runs the jobs. It starts at most 4 at the same time, so at least 6 pool connections stay free for lookups, the API and the tasks.
- **At most 1,000 jobs wait**, in arrival order, in memory. Each job is still written in its own transaction, as the redirect decision requires; nothing is merged or batched.
- **Overflow is dropped and counted.** A job that finds 1,000 jobs waiting is dropped. Dropped clicks are logged as one warning per minute with their number, never one line per click.
- **A failed write is not retried.** It is logged at `error` with the keyword and the link id, and never with the address, user agent, referrer or long URL.
- **Drain on shutdown.** When the server closes, after the requests in flight have finished, the writer waits up to 3 seconds for its jobs. Jobs still waiting then are dropped and their number is logged. The database pool is closed after that.
- **The lookup has a time limit.** The keyword lookup of a redirect, a statistics page or a prefix request waits at most 3 seconds, the wait for a pool client included. After that the visitor gets the 503 page, and a warning is logged without the path.

## Alternatives considered

### Fire-and-forget without a limit

It is the shortest code, but a burst or a slow database turns click writes into failed redirects, as described above.

### Batch the waiting clicks into one transaction

Fewer round trips, but the redirect decision rejected it: a batch loses more clicks at once on failure, and the load does not need it.

### Write the click before answering

It adds the write to every redirect, which the redirect decision rejected.

### A separate pool for click writes

It isolates the writes as well, but adds connections to PostgreSQL, whose memory is limited to 512 MB on the reference machine, and a second pool to configure and close.

### No time limit on the lookup

A hanging database would hold visitors for 30 seconds, and their connections with them, instead of answering a clear 503 page.

## Consequences

- Redirects keep at least 6 pool connections, whatever the click writes do.
- Besides a process crash and a database outage, a click can now be lost when 1,000 clicks are already waiting, or when the process stops and the writes do not finish within 3 seconds. Both are logged with the number of clicks lost.
- The waiting jobs hold a few hundred kilobytes at most.
- A click is counted on the day of the request, not of the write, so a waiting job near midnight lands on the right day.
- The release latency check sends redirects at a steady rate and checks both the p95 and that every click was recorded.
