---
id: 0018
status: accepted
date: 2026-12-10
features: [links, importer]
supersedes: none
---
# Generated keywords are random, not sequential

## Context

When a user does not choose a keyword, the product must generate one. YOURLS, which this product rewrites, numbers links in sequence by default (`1`, `2`, ... `a`, `b`, ...). That keeps keywords as short as possible, but anyone can walk the sequence and find every link on the instance, including links to unlisted documents. Its counter was also read and written without a lock, so two requests could get the same keyword. Short links matter to users, but a showcase that is open to the internet should not expose every target to enumeration.

## Decision

Generated keywords are random strings of lowercase letters and digits, of `KEYWORD_LENGTH` characters (default 6, allowed 1 to 100), drawn from a cryptographically secure source. A collision with an existing or reserved keyword is retried with a new random value, up to a fixed number of attempts, and the unique constraint on keywords makes the final check. There is no sequential mode. Custom keywords chosen by the user are unaffected.

## Alternatives considered

### Sequential keywords from a PostgreSQL sequence (today's default)

This is race-free and gives the shortest keywords, but it lets anyone enumerate every link.

### Both modes, chosen by configuration

This means two code paths and tests for a choice that most self-hosters will not make knowingly. It can be added later if users ask.

## Consequences

- New generated keywords are 6 characters instead of 1 to 3 for a young instance. Users who want shorter links choose a custom keyword or lower `KEYWORD_LENGTH`.
- Imported YOURLS keywords keep their sequential values. Only new links use random keywords.
- With 36^6 (about 2 billion) possible keywords, collisions stay rare for any realistic number of links.
