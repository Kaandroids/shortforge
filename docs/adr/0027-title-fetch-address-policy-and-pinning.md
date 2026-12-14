---
id: 0027
status: proposed
date: 2026-12-14
features: [links]
supersedes: none
---
# Title fetches allow only public addresses by a default-deny policy, connect to the address they checked, and use no proxy

## Context

When a link is created without a title, Shortforge fetches the page title from the long URL. The validation decision sets the rules for that outbound request: it runs only after the link passes validation; each host is resolved once and the connection goes to the checked address; loopback, private, link-local, multicast and reserved ranges are refused, for IPv4 and IPv6; each redirect is checked again, with at most 3; the timeout is 3 seconds, at most 256 KB is read, and only `text/html` is parsed. It does not say how "reserved" is decided, how the connection is tied to the checked address, or what happens with an outbound proxy.

The request is made by the server, inside the operator's network, for a URL any signed-in user or API key can choose. That is a server-side request forgery risk. Four facts make the simple approach weak:
- **Lists of bad ranges age.** Registries add special-purpose IPv6 ranges over time, and a list of refused ranges lets every new one through.
- **IPv6 can carry IPv4.** IPv4-mapped (`::ffff:a.b.c.d`), IPv4-compatible (`::a.b.c.d`), NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`) and Teredo (`2001::/32`) addresses embed an IPv4 address. Depending on the host's network, a connection to such an address can reach the embedded IPv4 address, `127.0.0.1` included.
- **DNS can change between check and use.** If the address is checked and then the HTTP client resolves the name again, a hostile name server can answer a public address the first time and a private one the second time (DNS rebinding).
- **A proxy hides the destination.** Through an HTTP proxy, the proxy resolves the name and connects. The address check would then look at the proxy, not at the target. The system being replaced offered a proxy setting for title fetches.

## Decision

- **Default deny for addresses.**
  - **IPv4:** an address is public unless it lies in a special-purpose range: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.31.196.0/24`, `192.52.193.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `192.175.48.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` and `240.0.0.0/4`.
  - **IPv6:** an address is public only inside the global unicast range `2000::/3`, and outside `2001::/23`, `2001:db8::/32`, `3fff::/20` and `5f00::/16`. A zone id makes it non-public.
  - **Embedded IPv4:** IPv4-mapped, NAT64 `64:ff9b::/96` and 6to4 addresses are judged by their embedded IPv4 address. IPv4-compatible and Teredo addresses are refused outright.
- **All records, then one connection.** A host name is resolved once to all its A and AAAA records. If any one is not public, nothing is fetched. Otherwise the connection goes to the first checked address. The HTTP request keeps the host name for the `Host` header, TLS certificate checks and SNI, and receives the address through a lookup function that never asks DNS again.
- **Every redirect starts over.** A redirect target is parsed, resolved, checked and pinned in the same way before any request is made to it. The fourth redirect ends the fetch.
- **No proxy.** The fetch never goes through a proxy. No environment variable or setting turns on a proxy, and none turns off the address check.
- **Limits.** One 3-second deadline covers DNS, connections, redirects and the body. At most 256 KB of decoded body is read; `gzip`, `deflate` and `br` are decoded within that cap. Only a 200 answer with `text/html` is parsed.
- **No cookies or credentials.** The fetch sends no cookie, referrer or credential. URLs with credentials are not fetched.
- **Failure is silent to the user.** A refused or failed fetch gives no title, and the link is still created. The reason is logged at `debug`, without the URL or the host.
- **Built-ins only.** The fetch uses Node's `http`, `https`, `dns`, `zlib`, `net.BlockList` and `TextDecoder`, so no HTTP client library brings its own proxy or redirect handling.

## Alternatives considered

### A list of refused ranges for IPv6, like the IPv4 list

It looks symmetric. But the IPv6 address space has many special-purpose blocks, and new ones are still being assigned. Allowing only `2000::/3` covers today's blocks and future ones outside it.

### Resolve, check, then let the HTTP client resolve again

This is the most common implementation. It is open to DNS rebinding, which the validation decision rules out.

### An outbound proxy setting, as before

Some networks require a proxy for outbound traffic. Behind a proxy, the address check cannot see the destination, so the guard would be meaningless. Without a proxy, title fetching simply fails in such networks, and links are still created with the URL as their title.

### A third-party SSRF-safe HTTP agent library

Such libraries implement the same checks. But their range lists and defaults change with their releases, and the fetch here is small enough to own and test: about two hundred lines with the exotic address forms covered by unit tests.

### Restrict fetches to ports 80 and 443

This would also block port scans of public hosts. But the only answer the fetch gives back is a page title, from a public address. Links to sites on other ports would lose their titles for little gain.

## Consequences

- **What is reachable.** Title fetches reach only globally routable addresses: no cloud metadata endpoint, no service in the operator's private network, no loopback service of the container.
- **Lost titles.** A site whose name has any non-public record, a site behind a mandatory proxy, and a site in a newly assigned IPv6 block outside `2000::/3` get no fetched title. Such links show their URL until a user types a title.
- **Upkeep.** The range lists are code, covered by unit tests that check both edges of every range. A new IPv4 special-purpose assignment needs a code change, and the IPv6 rule needs one only for a new block inside `2000::/3`.
- **Load.** Each creation without a title can hold one outbound connection for at most 3 seconds and 256 KB. The creation limit of 60 per minute per user or key bounds this.
- **Tests.** Tests replace the resolver and the address check through a constructor option of the fetcher. No configuration can reach that option, and a test proves that the production fetcher refuses a server on `127.0.0.1`.
