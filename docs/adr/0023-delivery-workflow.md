---
id: 0023
status: proposed
date: 2026-12-10
features: [operations, api, accounts, links, stats, redirect, importer]
supersedes: none
---
# Every change reaches main through a pull request that merges itself once CI and the reviewer agents pass

## Context

Shortforge is built by one maintainer working with AI agents, in a public repository. The maintainer wants the agents to keep working without waiting for a human merge on every change. They still want `main` always releasable, and every change reviewed and tested. The work is planned as issues in milestones.

## Decision

- **Protected `main`:** no direct pushes and no force-pushes. Every change is a pull request, which must pass the required CI checks and be up to date with `main`.
- **One issue, one pull request:**
  - branch `issue/<number>-<slug>`;
  - commit messages in Conventional Commits style (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), each ending with the agent co-author line when an agent wrote it;
  - the pull request body links the issue (`Closes #<number>`) and follows the template.
- **Reviews:** every pull request is reviewed by two reviewer agents: one for correctness, tests and design, one for security. Their findings are settled before merging.
- **Merging:** once CI is green and the reviewers pass, the pull request is squash-merged by the agent that built it. The maintainer can review any pull request, and reviews each milestone as a whole.
- **Parallel work:** at most two issues are built at the same time, each in its own git worktree.
- **Technical designs:** each milestone has one, written before its code and kept in the repository. It is not held for approval.
- **Ownership:** `CODEOWNERS` names the maintainer for the whole repository. No approving review is required, because one GitHub account both builds and owns the repository.

## Alternatives considered

### The maintainer merges every pull request

It is the safest, but with about fifty pull requests it makes the maintainer the bottleneck.

### Merge by risk (the maintainer merges security-sensitive changes)

It is a middle ground. The maintainer chose full automation and reviews per milestone instead.

### A develop branch with one pull request per milestone

It gives fewer, larger reviews, but `main` lags and conflicts accumulate.

## Consequences

- Changes land quickly. The quality gate is CI plus the reviewer agents, so the CI checks must be strict.
- A bad change on `main` is fixed forward with a new pull request, or reverted with a revert pull request.
- The workflow is described for people and agents alike in `CONTRIBUTING.md`.
