---
id: 0028
status: accepted
date: 2026-12-17
features: [redirect, stats, operations]
supersedes: 0007
---
# Redirects answer 302 without caching; clicks are written by a bounded background writer, database time is bounded, and statistics reads cannot crowd out redirects

## Context

The redirect decision (0007) says that a redirect answers `302` after one lookup by the unique keyword index, that the click is recorded after the response is sent in one transaction (event, daily count, link total), that the redirect never waits for that write, and that clicks are not queued in memory and batch-written. It does not say how many click writes may run at once, what happens when the database is slow, what happens to writes still running when the process stops, how many clicks one visitor can add, or how the public statistics reads share the database with redirects. This decision restates the rules of 0007 that stay and adds those answers, so it supersedes 0007.

The facts that make this matter:
- **One pool for everything.** The process has one PostgreSQL pool of 10 connections, shared by redirects, the API, the admin app, the public statistics page and the daily tasks. A pool client is waited for at most 2 seconds; then the request fails as "database unavailable".
- **Fire-and-forget is unbounded.** If every redirect starts its own click transaction without a limit, a burst of visits or a slow database makes the writes take every pool connection, and the lookups of the next redirects fail although the database could still answer reads.
- **A query can hang.** A query on a database that accepts the connection but does not answer keeps its connection, and a client-side timer alone does not give the connection back.
- **The public statistics endpoint is open to anyone.** Each answer runs several aggregate queries. At 120 calls per minute per address, a few addresses could keep every connection busy with statistics.
- **Anyone can inflate a count.** A script that requests one short link in a loop adds a click per request; nothing in 0007 stops it.
- **Shutdown closes the pool.** Writes started after a response may still run when the pool closes. Docker stops the container 10 seconds after `SIGTERM`, and the application exits by itself after 8 seconds.
- **Load.** The target is a few thousand redirects a day and a redirect under 50 ms at the server (p95) on a 2 GB machine. A click transaction is five short round trips on the same machine.

## Decision

**Kept from 0007.**
- `GET /{keyword}` looks the keyword up by its unique index, exactly and case-sensitively, and answers `302 Found` with `Location` set to the long URL and `Cache-Control: private, no-store`. There is no in-memory link cache. `HEAD` gets the same answer and records no click.
- The click is recorded after the response has been sent, in one transaction that inserts the event, increments the daily count and increments the link's total. A failure is logged with the keyword and never shown to the visitor. Clicks are not batch-written.
- Unknown keywords and malformed requests get a small HTML 404 page with status 404. `/` redirects to the admin interface or to `HOME_URL`. `GET /{keyword}+` serves the public statistics page and answers 404 for unknown keywords. `/robots.txt` and `/favicon.ico` are fixed answers. The fixed paths win over keywords, and the reserved words cannot be keywords. If the database is down, redirects fail with a 503 page.

**Added.**
- **A click is a small job.** After the `302` has been sent, the redirect checks that the writer has room, then reduces the client address, user agent and referrer to the coarse click fields (the analytics decision) and builds a job of the link id, the keyword, the time of the request and those fields. The raw values never leave the request.
- **At most 4 click transactions at once**, so at least 6 pool connections stay free for lookups, the API and the tasks. **At most 1,000 jobs wait** in memory, in arrival order; each job is still its own transaction.
- **At most 10 recorded clicks per minute per address and link.** The counter is in memory (a fixed window per address key and link id, with a bounded least-recently-used map). A visitor over the cap is still redirected; the click is not recorded.
- **Dropped clicks are counted, not logged one by one.** A job refused because the queue is full, because of the per-address cap, or at shutdown is counted; the counts are logged as one warning per minute with the reason. A failed write is logged at `error` with the keyword and the link id and is not retried.
- **Drain on shutdown.** When the server closes, after the requests in flight have finished, the writer waits up to 2 seconds for its jobs and drops the rest, logging their number.
- **Database time is bounded.** Every connection of the pool has a server-side `statement_timeout` of 5 seconds, so a hung query gives its connection back; the migration runner lifts it inside its own transaction. The keyword lookup of a redirect, a `+` page or a prefix request also waits at most 3 seconds in all, the wait for a pool client included; then the visitor gets the 503 page.
- **At most 2 statistics reads at once.** The admin and public statistics endpoints share one gate of 2 concurrent read transactions. Public reads may hold at most 1 of the 2 places, so that public cache misses cannot block admin reads. A request that cannot start within 1 second gets `503` with `Retry-After: 5`, and so does one that finds 50 reads already waiting, at once. Public answers are kept for 60 seconds in a bounded in-memory cache (500 answers), so repeated views of one page cost no query.

## Alternatives considered

### Fire-and-forget without a limit

It is the shortest code, but a burst or a slow database turns click writes into failed redirects.

### Batch the waiting clicks into one transaction

Fewer round trips, but 0007 rejected it: a batch loses more clicks at once on failure, and the load does not need it.

### Write the click before answering

It adds the write to every redirect, which 0007 rejected.

### A separate pool for click writes or statistics

It isolates the work as well, but adds connections to PostgreSQL, whose memory is limited to 512 MB on the reference machine.

### Only a client-side timer on the lookup

The visitor gets an answer, but the hung query keeps its connection; a few of them exhaust the pool.

### No cap per visitor

Simpler, but one script could make any link's count meaningless. Ten clicks a minute per address and link is far above what a person does and keeps counts useful.

## Consequences

- With 4 click writes and 2 statistics reads running, 4 pool connections remain for lookups.
- Amendment after review: at most 4 keyword lookups run at once, counted until their query ends. Beyond that a visitor gets the 503 page at once instead of queueing for a pool connection, and the refusal is counted in the `redirect.lookupSlow` line. The pool budget is lookups at most 4, click writes at most 4 and statistics reads at most 2: the 10 connections of the pool. One statistics read also has an overall limit of 10 s (checked before each statement), so a read of several statements cannot hold its place for the sum of their 5-second limits; a read over a limit answers 503 with `Retry-After: 5`.
- Amendment after the M5 release check: refusing every lookup beyond the 4 running ones answered `503` to small bursts under normal load (4 of 3,000 redirects at 50 a second, 79 of 30,000 at 100 a second). The cap of 4 and the pool budget stay; a lookup beyond them now waits in a first-in-first-out list of at most 64, and its 3-second limit covers the wait and the lookup together. The visitor gets the 503 page at once when 64 lookups already wait, and at the 3-second limit otherwise; a visitor who disconnects while waiting leaves the list. A flood of keywords is still refused at once once the list is full.
- Besides a process crash and a database outage, a click can now be lost when 1,000 clicks are already waiting, when one address clicks one link more than 10 times a minute, or when the process stops and the writes do not finish within 2 seconds. All are logged with counts.
- Visitors behind one shared address (an office, a carrier NAT) share the cap of 10 clicks a minute per link.
- A statement over 5 seconds fails everywhere in the application; statistics reads were already limited to 5 seconds.
- The public statistics page can show figures up to 60 seconds old.
- A click is counted on the day of the request, not of the write.
- The release latency check sends redirects at a steady rate and checks the p95 and that every click was recorded.
