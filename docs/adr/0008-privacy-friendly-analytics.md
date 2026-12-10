---
id: 0008
status: accepted
date: 2026-12-01
features: [stats, redirect, importer, operations]
supersedes: none
---
# Click analytics store no IP addresses, keep only coarse visitor data, and expire it

## Context

The reference instance runs in the EU and is open to EU users, so the GDPR applies. The product must make GDPR-friendly operation the default for every self-hoster: no raw IP addresses stored and configurable retention. The PHP system this product replaces stored the full IP address, the full user agent and the full referrer URL of every click, plus the creator's IP address on every link, and kept them forever. It also sent every visited referrer domain to a third-party favicon service and loaded its charts from a third-party script. Statistics pages are public but must not show traffic sources. All figures use one time zone set per site.

## Decision

- **Click events.** Each click stores only:
  - its time;
  - the country (two-letter code, looked up from the client address in a bundled DB-IP "IP to Country Lite" database, licensed CC BY 4.0);
  - the referrer's host name (no path, no query; empty for direct traffic);
  - the browser family, operating system family and device type, parsed from the user agent by a small MIT-licensed parser.
  The client address and the full user agent are used in memory to derive these fields and are never written to the database or the logs.
- **No creator address.** Links record which user created them, never an IP address.
- **Daily counts.** A `click_daily` table keeps the number of clicks per link and per day, cut in the site time zone (`SITE_TIMEZONE`, default `UTC`). Daily counts hold no personal data and are kept as long as the link exists.
- **Retention.** Click events older than `CLICK_RETENTION_DAYS` (default 180; `0` keeps them forever) are deleted by an in-process task once a day. Graphs over longer periods use the daily counts.
- **Public and private statistics.** The public statistics page shows the total, clicks over time and countries. The admin view adds referrer hosts, browsers, operating systems and devices. The public page can be turned off with `PUBLIC_STATS=false`. It shows the figures of its own link only. Combining the figures of all links that share a long URL is an admin-view option, offered when duplicates are allowed.
- **No switch to stop recording.** Click recording is always on. The privacy control is the retention period, not a switch that leaves totals without any detail.
- **No third parties.** Charts are drawn by the bundled client code. No favicon, font or script is loaded from a third party.

## Alternatives considered

### Store a hashed or truncated IP address

A hash of an IP address is still personal data under the GDPR and can be reversed by brute force over the IPv4 space. Truncation still identifies small networks. Neither is needed for the figures the product shows.

### Store only daily aggregates, no events

This is the most private option, but it loses the per-dimension breakdowns for recent traffic that users rely on.

### Keep full detail and leave privacy to each operator

This contradicts the requirement that privacy be the default.

## Consequences

- Unique-visitor counts are not available, because without an identifier, repeat visits cannot be told apart. The product shows clicks, not visitors.
- After the retention period, only totals and per-day counts remain for old clicks.
- Changing `SITE_TIMEZONE` later does not re-cut past days.
- The geolocation database must be refreshed by a product release. Its age is shown on the about page.
- Imported YOURLS click history goes through the same reduction. Raw IP addresses from the old database are read but never stored.
