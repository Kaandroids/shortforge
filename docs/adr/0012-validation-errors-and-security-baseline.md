---
id: 0012
status: accepted
date: 2026-12-01
features: [redirect, links, stats, api, accounts, operations, importer]
supersedes: none
---
# Inputs are validated at the boundary, errors never leak internals, and outbound fetches are guarded

## Context

The PHP system this product replaces had several weaknesses:
- it read request parameters without checking that they existed or had the right type;
- it accepted dates and numbers it then misread, and links to `file://`, `smb://` and `view-source:`;
- its error pages showed exception text, file paths, the database host and, in debug mode, SQL;
- it embedded unescaped text in JavaScript answers;
- it fetched page titles from user-supplied URLs with a check for internal addresses that did not cover DNS rebinding, and only for anonymous users.

## Decision

- **Validation:** every request is validated against a Zod schema before any handler code runs: parameters, query, body and headers. That covers types, ranges, lengths and allowed values. On `/api/v1`, unknown fields are refused, and invalid input gets 400 with Problem Details listing the fields. Redirect and page routes ignore unknown query parameters, so short links shared with tracking parameters such as `utm_source` keep working.
- **Long URLs:** they must be absolute `http` or `https` URLs of at most 2,048 characters. The admin form adds `https://` to input without a scheme before sending it.
- **Errors:** an unexpected error is logged with a request id and answered with a generic 500 page or Problem Details carrying that id. Exception messages, stack traces, SQL and paths never reach a response.
- **Security headers:** every page sets:
  - `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'`. There are no inline scripts and no third-party origins. Inline styles are allowed because the component library sets style attributes and injects its theme variables; scripts stay restricted to the site's own files;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: strict-origin-when-cross-origin`;
  - `frame-ancestors 'none'` on admin pages.
  Redirect responses carry no body.
- **Output encoding:** React escapes text by default, and the code does not use `dangerouslySetInnerHTML`.
- **Outbound fetches,** for page titles, follow these rules:
  - they run only after the link passes validation;
  - each host is resolved once, and the connection is made to that checked address, which defeats DNS rebinding;
  - loopback, private, link-local, multicast and reserved ranges, IPv4 and IPv6, are refused;
  - each redirect target is checked again, with at most 3 redirects;
  - the timeout is 3 seconds, at most 256 KB is read, and only `text/html` is parsed.
  These rules apply to every user.

## Alternatives considered

### Validate inside each handler

That is how the old code drifted. One schema per route is both the validation and the API description.

### Drop title fetching

It is useful and cheap with these guards, and a failed fetch simply leaves the title empty.

## Consequences

- Handlers can trust their input types. Validation code is not repeated.
- Some links YOURLS accepted (`ftp:`, `mailto:`, `file:`) cannot be created. The importer reports them and skips them.
- Operators debug from the logs with the request id shown to the user, not from the page.
