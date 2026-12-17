---
id: 0030
status: proposed
date: 2026-12-17
features: [operations]
supersedes: none
---
# Images are scanned for known vulnerabilities, and a release is published only after a check on the Compose limits, with an SBOM and the check's results

## Context

The CI decision (0024) audits the production npm dependencies with `pnpm audit`, but nothing looks at the operating system packages of the image or at the tools the base image brings. The `node:22-alpine` base ships npm, npx, yarn and corepack, which the runtime never uses and which carry dependencies of their own. The release decision (0022) publishes the image on a version tag without measuring it. The first release must show that redirects are answered in under 50 ms at the server (p95) and that the stack fits the memory limits of 0010 on a 2 GB machine. The project has no cloud resources (0022), so CI has no 2 GB machine of its own; the maintainer has one, the showcase installation. Operators who must account for what they run ask for a software bill of materials (SBOM).

## Decision

- **No package managers in the runtime image.** The runtime stage removes npm, npx, yarn and corepack. CI checks that none of them is in the image.
- **Image scan on every pull request.** The CI `build` job scans the built image with Grype, through Anchore's action pinned by commit, and fails on a vulnerability of severity high or critical for which a fixed version exists. An accepted exception is an entry in `.grype.yaml` with its reason and a review date. Grype needs no account and no token.
- **A release check before publishing.** `scripts/release-check.ts` starts the image with the shipped Compose files and their limits (512 MB for the application and for PostgreSQL, 128 MB for Caddy) plus one CPU per service, imports a generated YOURLS database with the importer and compares its report with the expected numbers, measures redirect latency through Caddy and at the server, puts the stack under load while it samples memory, and writes the results as JSON and Markdown. It fails when the p95 is 50 ms or more, when a container is killed for memory or restarts, or when the peaks of all containers, the importer included, add up to more than 1,536 MB, which leaves 512 MB of a 2 GB machine to the operating system.
- **One release job.** On a version tag the release workflow builds the image once, runs the release check and the scan on it, makes an SPDX SBOM of it with Syft (Anchore's action, pinned by commit), pushes that same image with the version tag and `latest`, and creates the GitHub release with the image digest, the check's results and the SBOM attached. The job uses only the workflow's own token, with `contents: write` and `packages: write`.
- **The reference machine.** Before the first release, and whenever the memory budget changes, the maintainer runs the same script on a 2 GB machine and attaches its results to the release.
- **Pinned CI images.** The service containers of CI (PostgreSQL, and the YOURLS source databases of the importer tests) are pinned by digest; a CI step fails when the PostgreSQL digest of CI differs from the one in `compose.yaml`.

## Alternatives considered

### Trivy for the scan and the SBOM

It is as capable and also needs no account. Grype and Syft come from one project, and Grype can scan the very SBOM that is published, so one inventory serves both.

### Docker Scout

It needs a Docker account and a token, which 0024 rules out.

### Scan only at release time

Cheaper, but a vulnerable base image would be found only when a release is due, and the release would wait for the fix.

### A cloud machine of 2 GB for every release check

It would measure on the real size every time, but it needs a cloud account and credentials, which 0022 rules out. The Compose limits are the same on any host; only the total for the operating system is estimated, and the maintainer's run on the reference machine confirms it.

### SBOM attestations in the registry

BuildKit can attach an SBOM to the image itself. That needs the push to come from the build step, while the release pushes the image it has checked. The attached file can be added as an attestation later.

## Consequences

- A new advisory for the base image or an Alpine package can block unrelated pull requests until Dependabot updates the base digest or an exception is recorded, as `pnpm audit` already can.
- A release takes about 15 minutes longer, and a release that fails its check publishes nothing.
- Every release carries its digest, an SBOM and the measured latency and memory, so an operator can pin and audit what they run.
- The release workflow can write to the repository's releases; it still holds no secret beyond its own token.
