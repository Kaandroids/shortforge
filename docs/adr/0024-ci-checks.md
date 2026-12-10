---
id: 0024
status: accepted
date: 2026-12-10
features: [operations, api, accounts, links, stats, redirect, importer]
supersedes: none
---
# CI runs lint, types, unit and integration tests, browser tests against the image, the image build, a secret scan and a dependency audit

## Context

Pull requests merge themselves once CI and the reviewer agents pass, so CI is the main quality gate. The project is a public TypeScript repository on GitHub with a React interface, PostgreSQL, a MariaDB-based importer test, and a Docker image as its product.

## Decision

GitHub Actions runs one workflow on every pull request and on every push to `main`. Its required jobs:

1. **lint:** ESLint, a Prettier check and `tsc --noEmit` for server, client and shared code.
2. **test:** Vitest unit and integration tests, against a PostgreSQL 17 service container (and a MariaDB service for the importer tests once they exist).
3. **build:** the Docker image is built with the production Dockerfile.
4. **e2e:** Playwright runs against the built image, started with `compose.yaml` and `compose.dev.yaml`.
5. **security:**
   - gitleaks scans the change for secrets;
   - `pnpm audit --prod --audit-level high` fails on high or critical advisories in production dependencies.

Dependabot opens weekly update pull requests for npm, GitHub Actions and the Docker base images. They go through the same checks. No coverage threshold is enforced; coverage is reported in the job summary. A separate release workflow publishes the image on version tags.

## Alternatives considered

### A coverage gate (for example 80 %)

It invites tests written for the number. The plans name the tests each issue needs, and the reviewers check them.

### Third-party scanners (Snyk, CodeQL with a paid plan)

They add accounts and tokens. gitleaks, `pnpm audit` and Dependabot need none.

### Browser tests only on main

They would be cheaper, but a merged change could then break the interface, which a self-merging workflow cannot afford.

## Consequences

- A pull request takes a few minutes of CI, dominated by the image build and the browser tests.
- The branch protection on `main` requires all five jobs.
- A new advisory in a dependency can block unrelated pull requests until a Dependabot update is merged.
