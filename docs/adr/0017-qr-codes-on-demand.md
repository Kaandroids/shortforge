---
id: 0017
status: accepted
date: 2026-12-01
features: [links, api]
supersedes: none
---
# QR codes are generated on demand, not stored

## Context

Short links are often printed or shown on screens, where a QR code is the practical way to open them. YOURLS offers QR codes only through third-party plugins. The product should stay simple and avoid stored files and third-party services.

## Decision

`GET /api/v1/links/{id}/qr` returns a QR code of the short URL as SVG by default, or as PNG with `?format=png&size=`. It is generated on each request by the MIT-licensed `qrcode` package, with error correction level M. It is available to signed-in users and API keys. The link detail screen shows the code with download buttons. QR codes are not stored, and they encode the plain short URL, so scans are counted like any other click.

## Alternatives considered

### Generate in the browser only

This needs no server endpoint, but API users would have no way to get the code.

### Store generated images

There is nothing to gain at this load, and the images would go stale when a keyword is renamed.

## Consequences

- One small dependency is added, plus one endpoint.
- Scans cannot be told apart from other clicks. A tagged variant could come later.
