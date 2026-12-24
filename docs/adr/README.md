# Architecture decision records

<!-- One row per ADR file, ordered by id. Kept in sync with the files on disk. -->

| ID | Decision | Status | Features |
|---|---|---|---|
| [0001](0001-independent-mit-licensed-rewrite.md) | Shortforge is an independent, MIT-licensed rewrite that credits YOURLS | accepted | all |
| [0002](0002-single-application-and-database.md) | One application process and one PostgreSQL database | accepted | all |
| [0003](0003-stack.md) | TypeScript on Node.js with Fastify, React with Vite, PostgreSQL with Drizzle, tested with Vitest and Playwright | accepted | all |
| [0004](0004-data-model-integrity.md) | The database enforces integrity: keys, constraints and transactions | accepted | redirect, links, stats, accounts, operations, importer |
| [0005](0005-accounts-and-sessions.md) | Users live in the database; the browser uses server-side sessions; state changes never use GET | accepted | accounts, links, api, operations |
| [0006](0006-rest-api-with-api-keys-and-openapi.md) | A versioned JSON REST API with per-user API keys and a generated OpenAPI description | accepted | api, links, stats, accounts |
| [0007](0007-redirect-and-click-recording.md) | Redirects answer 302 without caching and record the click in one transaction after responding | superseded-by-0028 | redirect, stats |
| [0008](0008-privacy-friendly-analytics.md) | Click analytics store no IP addresses, keep only coarse visitor data, and expire it | accepted | stats, redirect, importer, operations |
| [0009](0009-admin-interface.md) | The admin interface is a redesigned React single-page app built with Mantine, meeting WCAG 2.2 AA | accepted | links, stats, accounts, operations |
| [0010](0010-container-deployment-and-configuration.md) | Deployment is one Docker Compose file, configured by environment variables, with a token-protected first-run setup | accepted | operations, redirect, accounts, importer |
| [0011](0011-built-in-rate-limiting.md) | Rate limits are built in and kept in memory | accepted | accounts, links, api, operations |
| [0012](0012-validation-errors-and-security-baseline.md) | Inputs are validated at the boundary, errors never leak internals, and outbound fetches are guarded | accepted | all |
| [0013](0013-logging-and-health.md) | Observability is structured logs to stdout and a health endpoint | superseded-by-0031 | operations, accounts, links, redirect |
| [0014](0014-no-plugin-system-or-custom-pages.md) | There is no plugin system and no custom server-side pages | accepted | redirect, links, api, operations |
| [0015](0015-signed-in-users-only-create-links.md) | Only signed-in users and API keys create links | accepted | links, api, accounts |
| [0016](0016-yourls-importer.md) | YOURLS users switch with a one-time importer that reads the YOURLS database | accepted | importer, links, stats, operations |
| [0017](0017-qr-codes-on-demand.md) | QR codes are generated on demand, not stored | accepted | links, api |
| [0018](0018-random-generated-keywords.md) | Generated keywords are random, not sequential | accepted | links, importer |
| [0019](0019-build-order.md) | Build order: foundation, accounts, links, redirects with statistics, importer | accepted | operations, api, accounts, links, stats, redirect, importer |
| [0020](0020-packaging-admin-app-and-country-database.md) | The server serves the built admin app, and the country database is fetched at build time with a pinned checksum | accepted | operations, links, stats |
| [0021](0021-libraries-for-user-agents-and-geolocation.md) | User agents are parsed with bowser and isbot, and the country database is read with maxmind | accepted | stats, importer |
| [0022](0022-infrastructure-and-releases.md) | No cloud infrastructure: operators run Compose behind Caddy, and CI publishes images on version tags | accepted | operations |
| [0023](0023-delivery-workflow.md) | Every change reaches main through a pull request that merges itself once CI and the reviewer agents pass | accepted | all |
| [0024](0024-ci-checks.md) | CI runs lint, types, unit and integration tests, browser tests against the image, the image build, a secret scan and a dependency audit | accepted | all |
| [0025](0025-migration-runner.md) | Migrations run through a small runner of our own over drizzle-kit's files | accepted | operations |
| [0026](0026-login-limits-and-hashing-gate.md) | Sign-in is limited per address, per IPv6 /48 and per canonical username, and password hashing runs at most two at a time | accepted | accounts, api, operations |
| [0027](0027-title-fetch-address-policy-and-pinning.md) | Title fetches allow only public addresses on ports 80 and 443 by a default-deny policy, connect to the address they checked, and use no proxy | accepted | links |
| [0028](0028-bounded-click-writer-and-lookup-time-limit.md) | Redirects answer 302 without caching; clicks are written by a bounded background writer, database time is bounded, and statistics reads cannot crowd out redirects | accepted | redirect, stats, operations |
| [0029](0029-least-privilege-compose-deployment.md) | The Compose deployment runs with least privilege: a non-superuser database role, only the variables each service needs, hardened containers and a pinned image version | accepted | operations, importer |
| [0030](0030-image-scan-sbom-and-release-check.md) | Images are scanned for known vulnerabilities, and a release is published only after a check on the Compose limits, with an SBOM, provenance and the check's results | accepted | operations, importer |
| [0031](0031-logging-health-and-operator-command-output.md) | Observability is structured logs and a health endpoint; the server logs to stdout, operator commands log to stderr | accepted | operations, accounts, links, redirect, importer |
| [0032](0032-trust-proxy-defaults-to-none.md) | `TRUST_PROXY` unset trusts no proxy; the importer refuses plain connections to public hosts | accepted | operations, accounts, redirect, importer |
