---
id: 0030
status: accepted
date: 2026-12-17
features: [operations, importer]
supersedes: none
---
# Images are scanned for known vulnerabilities, and a release is published only after a check on the Compose limits, with an SBOM, provenance and the check's results

## Context

The CI decision (0024) audits the production npm dependencies with `pnpm audit`, but nothing looks at the operating system packages of the image or at the tools the base image brings. The `node:22-alpine` base ships npm, npx, yarn and corepack, which the runtime never uses and which carry dependencies of their own. The release decision (0022) publishes the image on a version tag, in one job that holds write rights while it builds and runs code. The first release must show that redirects are answered in under 50 ms at the server (p95) and that the stack fits the memory limits of 0010 on a 2 GB machine. The project has no cloud resources (0022), so CI has no 2 GB machine of its own; the maintainer has one, the showcase installation. Operators who must account for what they run ask for a software bill of materials (SBOM) and for proof of where an image was built. The importer reads MySQL and MariaDB, and the official YOURLS image runs on MySQL.

## Decision

- **No package managers in the runtime image.** The runtime stage removes npm, npx, yarn and corepack. CI checks that none of them is in the image.
- **Image scan on every pull request.** The CI `build` job scans the built image with Grype, through Anchore's action pinned by commit and with an explicit Grype version, and fails on a vulnerability of severity high or critical for which a fixed version exists. An accepted exception is an entry in `.grype.yaml` with its reason and a review date. Grype needs no account and no token.
- **Pinned actions and images.** Every `uses:` of every workflow names a full 40-character commit; a test fails otherwise. The service containers of CI (PostgreSQL, MariaDB 10.11 and MySQL 8.4 for the importer tests) are pinned by digest, and a test fails when CI's PostgreSQL digest differs from the one in `compose.yaml`.
- **A release check.** `scripts/release-check.ts` starts the image with the shipped Compose files and their limits (512 MB for the application and for PostgreSQL, 128 MB for Caddy) plus one CPU per service, imports a generated YOURLS database and compares the report with the expected numbers, measures redirect latency through Caddy and at the server, puts the stack under load while it samples memory, and writes the results as JSON and Markdown. It fails when a p95 is 50 ms or more, when a container is killed for memory or restarts, or when the peaks of all containers, the importer included, add up to more than 1,536 MB, which leaves 512 MB of a 2 GB machine to the operating system.
- **Two release jobs.** On a version tag:
  - `verify` has only `contents: read` and checks out without keeping credentials. It builds the image once, runs the release check and the scan, makes an SPDX SBOM with Syft (Anchore's action pinned by commit, explicit Syft version), and uploads the saved image, its image ID, the check's results and the SBOM as artifacts;
  - `publish` needs `verify`, runs in the GitHub environment `release`, has `contents: write`, `packages: write`, `id-token: write` and `attestations: write`, and neither checks out nor installs anything. It loads the saved image, refuses it unless its ID equals the one `verify` recorded, pushes it with the version tag and `latest`, attaches a build provenance attestation to the pushed digest, and creates the GitHub release with the digest, the results, the SBOM and the deployment files.
  Both use only the workflow's own token.
- **Protected tags and releases.** A repository ruleset lets only the maintainer create `refs/tags/v*` and forbids updating or deleting them; releases are immutable once published. The infrastructure document records both settings.
- **The reference machine.** Before the first release, and whenever the memory budget changes, the maintainer runs the same script on a 2 GB machine and attaches its results to the release.

## Alternatives considered

### Trivy for the scan and the SBOM

It is as capable and also needs no account. Grype and Syft come from one project, and Grype can scan the very SBOM that is published, so one inventory serves both.

### Docker Scout

It needs a Docker account and a token, which 0024 rules out.

### Scan only at release time

Cheaper, but a vulnerable base image would be found only when a release is due, and the release would wait for the fix.

### One release job

Simpler, but the job that builds and runs the check (third-party packages, the test generator, Docker) would also hold the rights to push images and write releases.

### A cloud machine of 2 GB for every release check

It would measure on the real size every time, but it needs a cloud account and credentials, which 0022 rules out. The Compose limits are the same on any host; only the total for the operating system is estimated, and the maintainer's run on the reference machine confirms it.

### SBOM attestations from the build step

BuildKit can attach an SBOM to the image itself, but only when the build step pushes; here the publishing job pushes the image `verify` checked. The SBOM is a release asset, and the provenance attestation covers the pushed digest.

## Consequences

- A new advisory for the base image or an Alpine package can block unrelated pull requests until Dependabot updates the base digest or an exception is recorded, as `pnpm audit` already can.
- A release takes about 20 minutes longer, and a release that fails its check publishes nothing.
- Every release carries its digest, a provenance attestation, an SBOM and the measured latency and memory, so an operator can pin, verify and audit what they run.
- The `release` environment and the tag ruleset are repository settings that the maintainer keeps; the workflows cannot create them.
- CI runs the importer's tests on two database services.
