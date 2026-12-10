---
id: 0021
status: accepted
date: 2026-12-10
features: [stats, importer]
supersedes: none
---
# User agents are parsed with bowser and isbot, and the country database is read with maxmind

## Context

Each click is reduced to a country, a referrer host and browser, operating system and device families, and bots are marked as a device type. The full user agent and the client address are never stored. The libraries must be MIT licensed or similarly permissive, small, maintained and pure JavaScript, so the image needs no native build. A popular user-agent parser moved to a copyleft licence in its newer major versions.

## Decision

- **Browser, operating system and device:** `bowser` (MIT) derives the browser, operating system and device type from the user agent.
- **Bots:** `isbot` (Unlicense) marks crawlers, which are recorded with the device type `bot`.
- **Country:** `maxmind` (MIT) reads the bundled MMDB country database in memory and looks up the client address.

All three are used only inside the statistics module's field derivation, which both live clicks and the importer go through. The importer reads YOURLS databases with `mysql2` (MIT), as the importer decision states.

## Alternatives considered

### ua-parser-js

It is widely used, but versions 2 and later are AGPL licensed. Pinning an old MIT version would freeze it without fixes.

### A native MMDB reader

Faster, but it needs a native build in the image for no gain at this load.

## Consequences

- Browser and device detection is coarse. It is good enough for families, but it will not name every device model.
- The libraries and their licences are listed in the third-party notices on the about page.
- Replacing a library touches only the derivation function and its tests.
