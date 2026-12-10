---
id: 0001
status: accepted
date: 2026-12-01
features: [redirect, links, stats, api, accounts, operations, importer]
supersedes: none
---
# Shortforge is an independent, MIT-licensed rewrite that credits YOURLS

## Context

Shortforge is a showcase rewrite of YOURLS, the self-hosted PHP URL shortener. It is a new open source product that anyone can host on their own domain. It is not an official YOURLS project, and it must not present itself as one.

## Decision

Shortforge is published under the MIT license under its own name. The README and the about screen credit YOURLS as the product it was rewritten from, with a link to the YOURLS project. The YOURLS name is used only in that credit and in the name of the importer for YOURLS databases. The YOURLS logo, artwork and wording are not used. No code is copied from YOURLS; behaviour is reimplemented from its documented intent.

## Alternatives considered

### Keep the YOURLS name, as a "YOURLS 2" or "YOURLS-TS"

This would mislead users into taking it for an official release and would need the YOURLS maintainers' consent.

### Another license (AGPL, Apache 2.0)

YOURLS is MIT licensed, and so is the wish for this project. MIT keeps reuse simple for self-hosters and contributors.

## Consequences

- The product has its own identity in the UI, the docs and the Docker image name (`shortforge`).
- Dependencies must have licenses compatible with MIT distribution. For example, the bundled geolocation database must allow redistribution.
- Users coming from YOURLS find the importer under a name they recognise.
