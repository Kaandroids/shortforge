---
id: 0027
status: accepted
date: 2026-12-14
features: [links]
supersedes: none
---
# Title fetches allow only public addresses on ports 80 and 443 by a default-deny policy, connect to the address they checked, and use no proxy

## Context

When a link is created without a title, Shortforge fetches the page title from the long URL. The validation decision sets the rules for that outbound request: it runs only after the link passes validation; each host is resolved once and the connection goes to the checked address; loopback, private, link-local, multicast and reserved ranges are refused, for IPv4 and IPv6; each redirect is checked again, with at most 3; the timeout is 3 seconds, at most 256 KB is read, and only `text/html` is parsed. It does not say how "reserved" is decided, how names are resolved, how the connection is tied to the checked address, which ports are allowed, how many fetches may run at once, or what happens with an outbound proxy.

The request is made by the server, inside the operator's network, for a URL any signed-in user or API key can choose. That is a server-side request forgery risk. Several facts make the simple approach weak:
- **Lists of bad ranges age.** Registries add special-purpose IPv6 ranges over time, and a list of refused ranges lets every new one through.
- **IPv6 can carry IPv4.** IPv4-mapped (`::ffff:a.b.c.d`), IPv4-compatible (`::a.b.c.d`), NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`) and Teredo (`2001::/32`) addresses embed an IPv4 address. Depending on the host's network, a connection to such an address can reach the embedded IPv4 address, `127.0.0.1` included.
- **DNS can change between check and use.** If the address is checked and then the HTTP client resolves the name again, a hostile name server can answer a public address the first time and a private one the second time (DNS rebinding).
- **The system resolver is slow to give up and reads local files.** `dns.lookup` runs on the thread pool, cannot be cancelled and answers from `/etc/hosts`, where `localhost` and container names live.
- **The site's own public address is public.** A fetch to it reaches Shortforge itself, or another service behind the same proxy.
- **A proxy hides the destination.** Through an HTTP proxy, the proxy resolves the name and connects. The address check would then look at the proxy, not at the target. The system being replaced offered a proxy setting for title fetches.
- **Many creations at once mean many connections.** Each fetch can hold a connection for 3 seconds.

## Decision

- **Default deny for addresses.**
  - **IPv4:** an address is public unless it lies in a special-purpose range: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.31.196.0/24`, `192.52.193.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `192.175.48.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` and `240.0.0.0/4`.
  - **IPv6:** an address is public only inside the global unicast range `2000::/3`, and outside `2001::/23`, `2001:db8::/32`, `3fff::/20` and `5f00::/16`. A zone id makes it non-public.
  - **Embedded IPv4:** IPv4-mapped, NAT64 `64:ff9b::/96` and 6to4 addresses are judged by their embedded IPv4 address. IPv4-compatible and Teredo addresses are refused outright.
  - **The site's own addresses:** the addresses that the host of `PUBLIC_URL` resolves to (cached for 5 minutes) are refused as well.
- **Resolver.** Names are resolved with `dns.promises.Resolver`, A and AAAA queries together, with a 1-second timeout and 2 tries, against the system's name servers. When the fetch is aborted, the resolver's queries are cancelled. Local host files are not read.
- **All records, then one connection.** If any record is not public, nothing is fetched. Otherwise the connection goes to the first checked address. The request is built from the parsed URL; it keeps the host name for the `Host` header, the TLS certificate check and SNI, and receives the address through a lookup function that never asks DNS again.
- **Ports 80 and 443 only.** A URL on another port is not fetched, and a redirect to another port is not followed. The link is still created, with the URL as its title.
- **Every redirect starts over.** A redirect target is parsed, checked for port, resolved, checked and pinned in the same way before any request is made to it. The fourth redirect ends the fetch.
- **No proxy.** The fetch never goes through a proxy. No environment variable or setting turns on a proxy, and none turns off the address check.
- **Limits.** One 3-second deadline covers DNS, connections, redirects and the body. The request asks for `Accept-Encoding: identity`, and an answer with any other content encoding is not read, so nothing is decompressed. At most 256 KB of raw body is read. Only a 200 answer with `text/html` is parsed, and the title is found in linear time.
- **Load bound.** At most 8 fetches run at once in the process; a creation that finds 8 running gets no fetch and uses the URL as its title. With the creation limit of 60 per minute per user, this bounds the outbound connections, memory and time that title fetching can take.
- **No cookies or credentials.** The fetch sends no cookie, referrer or credential. URLs with credentials are refused as links and never fetched.
- **Failure is silent to the user.** A refused or failed fetch gives no title, and the link is still created. Only the reason and, for an error, its code are logged, at `debug`; never the URL, the host or an address.
- **Built-ins only.** The fetch uses Node's `http`, `https`, `dns`, `net.BlockList` and `TextDecoder`, so no HTTP client library brings its own proxy, decompression or redirect handling.

## Alternatives considered

### A list of refused ranges for IPv6, like the IPv4 list

It looks symmetric. But the IPv6 address space has many special-purpose blocks, and new ones are still being assigned. Allowing only `2000::/3` covers today's blocks and future ones outside it.

### Resolve, check, then let the HTTP client resolve again

This is the most common implementation. It is open to DNS rebinding, which the validation decision rules out.

### `dns.lookup`, the system resolver

It answers like every other program on the machine, including `/etc/hosts`. But it occupies a thread-pool slot for as long as the system's resolver waits, it cannot be cancelled when the 3-second deadline passes, and its host-file answers point at exactly the local services the guard is meant to keep out of reach.

### An outbound proxy setting, as before

Some networks require a proxy for outbound traffic. Behind a proxy, the address check cannot see the destination, so the guard would be meaningless. Without a proxy, title fetching simply fails in such networks, and links are still created with the URL as their title.

### A third-party SSRF-safe HTTP agent library

Such libraries implement the same checks. But their range lists and defaults change with their releases, and the fetch here is small enough to own and test: about two hundred lines with the exotic address forms covered by unit tests.

### Allow every port of a public address

Links to sites on other ports would keep their fetched titles. But the server could then be pointed at any service of any public host, its own public address included, to probe for open ports from the operator's network. Titles of the rare links on other ports are not worth that.

### Accept compressed answers

Most servers compress pages, and decompression would get more bytes of the page within the size limit. But decompression adds a bomb risk and code to guard it, while the title sits near the top of a page, and servers send uncompressed pages to a client that asks for `identity`.

## Consequences

- **What is reachable.** Title fetches reach only globally routable addresses on ports 80 and 443, never the site itself: no cloud metadata endpoint, no service in the operator's private network, no loopback service of the container.
- **Lost titles.** A site whose name has any non-public record, a site on another port, a site behind a mandatory proxy, a site that compresses regardless of `identity`, and a site in a newly assigned IPv6 block outside `2000::/3` get no fetched title. Such links show their URL until a user types a title.
- **NAT64 with a network-specific prefix.** A network that runs NAT64 under its own prefix inside `2000::/3`, rather than `64:ff9b::/96`, maps private IPv4 addresses to IPv6 addresses that look global. The policy cannot recognise them. Operators of such networks should not run Shortforge behind that NAT64, or should block the prefix at the firewall; the README's "Using Shortforge" section says so (M3 design, "Operator and contributor documentation").
- **Upkeep.** The range lists are code, covered by unit tests that check both edges of every range. A new IPv4 special-purpose assignment needs a code change, and the IPv6 rule needs one only for a new block inside `2000::/3`.
- **Load.** At most 8 outbound connections for titles exist at any time, each for at most 3 seconds and 256 KB. Beyond that, creations simply get no fetched title.
- **Tests.** Tests replace the resolver and the address check through a constructor option of the fetcher. No configuration can reach that option, and a test proves that the production fetcher refuses a server on `127.0.0.1`.
