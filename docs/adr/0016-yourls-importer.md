---
id: 0016
status: accepted
date: 2026-12-01
features: [importer, links, stats, operations]
supersedes: none
---
# YOURLS users switch with a one-time importer that reads the YOURLS database

## Context

There is no live installation to migrate. YOURLS users should still be able to switch, keeping their links and click history. YOURLS stores its data in MySQL or MariaDB:
- the links (keyword, long URL, title, creation time, creator IP, click count);
- a click log (time, keyword, referrer URL, user agent, IP address, country);
- an options table.

Shortforge stores no IP addresses, and only coarse visitor data that expires. The switch is a single move: there is no period where both run side by side.

## Decision

A command in the Shortforge image, `shortforge import-yourls`, connects read-only to the YOURLS database through `mysql2`. It takes:
- `--mysql-url`;
- `--prefix`, default `yourls_`;
- `--dry-run`, which reports without writing;
- `--on-conflict skip|rename`, default `skip`.

The import:
- reads links and click logs in batches, each batch in one transaction;
- inserts links with their keyword, long URL, title and creation time;
- attributes the links to a chosen Shortforge user (`--owner`);
- turns each click into a Shortforge click: the country from the log's country column or the bundled database, the referrer host, and the browser, operating system and device from the user agent. The IP address is read in memory and dropped;
- folds clicks older than the retention period into daily counts only, never into events;
- keeps the link totals equal to the YOURLS counts, or to the number of logged clicks if that is higher;
- skips, or renames on request, links that would break Shortforge's rules (keyword taken or reserved, URL not `http`/`https`, keyword too long);
- prints a report: links imported, skipped with reasons, and clicks imported.

Users, passwords, options and plugin data are not imported. A short README section maps the YOURLS API to the Shortforge API.

## Alternatives considered

### Import from a SQL dump or CSV export

This avoids a database connection, but needs a dump parser, or each user exporting in the right format. Most YOURLS users can reach their database, and the Docker network or an SSH tunnel makes it reachable.

### An import screen in the admin interface

Friendlier, but it needs database credentials entered in a browser, and progress handling for long imports. It can be added later on top of the same code.

### Keep raw click logs as they are

This contradicts the privacy defaults.

## Consequences

- The importer is the only code that talks to MySQL. `mysql2` is a dependency used only by this command.
- Re-running the import skips links already present, so an interrupted import can be resumed.
- Imported statistics have the same detail as native ones. The original IP addresses and full user agents are gone after the switch.
