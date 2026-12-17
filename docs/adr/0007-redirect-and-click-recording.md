---
id: 0007
status: superseded
superseded_by: 0028
date: 2026-12-01
features: [redirect, stats]
supersedes: none
---
# Redirects answer 302 without caching and record the click in one transaction after responding

## Context

Redirects must stay fast: a few thousand a day, with a target of under 50 ms at the server on a small machine. In the system this product replaces:
- redirects were permanent (301) without cache headers, so browsers could skip later visits and the click was never counted;
- unknown or empty requests were sent to the site's home page, or failed;
- the click counter and the click log were two separate writes, so they could disagree, and a failure lost the click silently.

## Decision

- **Matching:** `GET /{keyword}` looks the keyword up by its unique index. It answers `302 Found` with `Location` set to the long URL and `Cache-Control: private, no-store`. The keyword match is exact and case-sensitive.
- **Recording:** the click is recorded after the response has been sent. One transaction inserts the click event, increments the daily count and increments the link's total counter (see the analytics decision for what an event holds). A failure is logged with the keyword and is never shown to the visitor. The redirect does not wait for the write.
- **Unknown keywords and malformed requests** get a small HTML 404 page with status 404. The root path `/` redirects to the admin interface, or to `HOME_URL` when the operator sets one.
- **Public statistics:** `GET /{keyword}+` serves the public statistics page of that link. It answers 404 for unknown keywords.
- **Fixed answers:** `/robots.txt` serves a fixed policy (allow short links, disallow `/admin` and `/api`), and `/favicon.ico` serves the product icon.
- **Reserved keywords:** the router registers fixed paths first (`/admin`, `/api`, `/assets`, `/healthz`, `/robots.txt`, `/favicon.ico`). These words, plus `setup`, are reserved and cannot be used as keywords. `/setup` itself is not a route; it answers 404.
- **No cache:** there is no in-memory link cache. A lookup on the unique keyword index in PostgreSQL meets the latency target at this load. A latency check against the built image verifies it.
- **`HEAD` requests** get the same answer as `GET`, but record no click.

## Alternatives considered

### 301 Moved Permanently, as before

Browsers cache it, so repeat visits are not counted, and a changed target is not followed.

### 307 or 308

A 307 keeps the request method, which brings no benefit for links opened with GET, and a 308 is permanent. A 302 is the conventional choice for short links.

### Record the click before redirecting

This would add the write latency to every redirect.

### Queue clicks in memory and batch-write them

This is faster under heavy load, but it loses clicks on restart and adds code the load does not need.

## Consequences

- Every visit reaches the server and is counted. That is the point of the product's statistics.
- A click is lost only if the process dies between the response and the commit, or if the database is down. Both cases are logged.
- If the database is down, redirects fail with a 503 page. There is no cache to serve from.
