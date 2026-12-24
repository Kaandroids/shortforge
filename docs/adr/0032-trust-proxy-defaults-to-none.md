---
id: 0032
status: proposed
date: 2026-12-24
features: [operations, accounts, redirect, importer]
supersedes: none
---
# TRUST_PROXY unset trusts no proxy; the importer refuses plain connections to public hosts

## Context

The deployment decision (0010) gives `TRUST_PROXY` a default: the private ranges Docker networks use. The sign-in limits (0026), the click cap and the country of a click all read the client address that the application resolves from `X-Forwarded-For`. With the private-range default, any process that reaches the application from a private address can choose that address: a proxy on the host that does not overwrite the header, an SSH tunnel or `socat` all connect from the bridge gateway, which lies in a trusted range. A client behind such a path can then dodge the rate limits, use up someone else's, or pick the country that is counted. The importer decision (0016) has a similar gap: without `ssl` it connected in clear text to any host, public or not.

## Decision

- **`TRUST_PROXY` unset or empty means `none`:** no proxy is trusted, `X-Forwarded-For` is ignored and the client address is the address of the connection. This amends the default stated in 0010, which stays as written, and the line of 0026 "(the default trusts every private range)".
- An operator who runs a proxy sets `TRUST_PROXY` to its address, as narrow as possible. The Caddy override already sets Caddy's exact addresses. The development and CI Compose settings name their own value.
- Startup still warns while the variable is unset, now saying that no proxy is trusted and that every visitor counts with the proxy's address until it is set.
- The importer refuses a connection without `ssl` when the host resolves to any address that is not loopback or private, with the code `PLAINTEXT_PUBLIC` and a message that names `ssl=verify`. This amends 0016, which allowed a connection in clear text to any host. The driver's own refusal to fetch the server's public key stays as a fallback.

## Alternatives considered

### Keep the private-range default with a startup warning

Nothing breaks for an installation that works today, but the unsafe setting stays the one an operator gets by doing nothing, and a warning in a log is read by few. A failure that makes every visitor share one address is visible at once and is fixed with one variable; a forged address is not visible at all.

## Consequences

- An installation behind a proxy other than the Caddy override must set `TRUST_PROXY` after the upgrade, or visitors share the proxy's address. The README and `/healthz` (`viaTrustedProxy`) show how to check it.
- The reference setup and the browser tests are unaffected, because they set their own value.
- A YOURLS database on a public address needs `ssl=verify`; the importer no longer sends its login and the click log in clear text.
