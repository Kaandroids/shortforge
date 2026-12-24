# Cutover plan: Shortforge 1.0.0 replaces YOURLS

This plan moves a YOURLS installation to Shortforge 1.0.0 in one switch. Its steps follow the README's [Moving from YOURLS](../../README.md#moving-from-yourls) guide, and this document adds the order, the checks, the timings and the rollback. Commands assume the deployment files of the release in the current directory and the Compose variables in `.env`, as in the README's [Quick start](../../README.md#quick-start).

## Summary

- **What is switched:** the DNS record of the short domain moves from the YOURLS server to the machine where Caddy proxies to Shortforge. There is no period with both systems serving on purpose. Every short link, statistics page and API call goes to Shortforge after the switch.
- **Who:** the operator of the installation runs every step. One person can do it alone. A second person checking the short links from outside is useful but not required.
- **When:** at a quiet hour, after the DNS time to live was lowered a day before (step 1).
- **How long:**
  - the preparation steps take an hour;
  - the window from freezing YOURLS to the switch takes minutes plus the import time: about 1 minute for 5,000 links with 200,000 clicks on one CPU (measured by the release check), and 2 seconds for 67 links with 287 clicks;
  - the switch itself takes effect within the time to live.

## Preconditions

- [ ] **Release:** CI is green on the release commit. The release check passed, and its `release-check.md` is attached to the release.
- [ ] **Shortforge:** installed from the release assets, checksums checked, running behind Caddy on the new machine. `GET /healthz` reports `"status":"ok"` and the release version.
- [ ] **Owner:** the user who will own the imported links exists (setup or the Users screen).
- [ ] **YOURLS version:** YOURLS is 1.8 or later, on MySQL or MariaDB.
- [ ] **Reader:** a `SELECT`-only reader user exists on the YOURLS database, reachable from the import container as the README describes: the network overlay, the host overlay or a tunnel.
- [ ] **Dry run:** a dry run of the import (step 3) ran on the day, and its report was read. Skipped or renamed keywords are known and accepted.
- [ ] **Backups:** both databases are backed up, and the Shortforge backup was restored once on a test copy.
- [ ] **TLS:** Caddy already has a certificate for the short domain, or can get one at the switch: ports 80 and 443 are reachable on the new machine.
- [ ] **API clients:** their owners know the switch time and have moved to the Shortforge API ([mapping](../yourls-api-mapping.md)).

## Steps

1. **Lower the time to live** of the short domain's DNS record to 300 seconds, at least one old time-to-live before the switch.
   - *Who:* the operator, in the DNS provider.
   - *Check:* `dig +noall +answer <short domain>` shows the new time to live.
2. **Back up Shortforge** (README, [Backup and restore](../../README.md#backup-and-restore)) under `umask 077`. This backup is the way to undo the import.
   - *Check:* the dump file exists, is not empty and has mode `600`.
3. **Dry run** the import with the command from the README section [Moving from YOURLS](../../README.md#moving-from-yourls), adding `--dry-run`.
   - *Check:* exit code 0. "Links read" equals the number of rows of the YOURLS `url` table. The skipped and renamed keywords are the expected ones.
4. **Freeze YOURLS:** stop creating links in YOURLS (tell its users; remove their access if you can). Short links keep redirecting on YOURLS until the switch.
   - *Check:* note the row count and the sum of `clicks` of the YOURLS `url` table, and the row count of its `log` table.
5. **Import** with the same command without `--dry-run`. Its audit line goes to `operator-audit.log`.
   - *Check:* exit code 0. "Links read" equals the noted row count. "Links imported" plus "Links skipped" equals "Links read". The report's click lines add up to the noted clicks.
6. **Verify the data** before switching:
   - the `links` count of Shortforge equals "Links imported";
   - for a sample of keywords (the most clicked ones, one with non-ASCII characters, and every renamed one), the long URL and the click count match YOURLS;
   - `curl -sI -H 'Host: <short domain>' http://127.0.0.1/<keyword>` on the new machine answers `302` with the right `Location`.
7. **Switch:** change the DNS record of the short domain to the new machine.
   - *Who:* the operator.
   - *Check:* from outside, `curl -sI https://<short domain>/<keyword>` answers `302` (YOURLS answered `301`), and `https://<short domain>/healthz` answers `"status":"ok"`.
8. **Watch** for one hour (see Monitoring), then announce the switch as done.
9. **Clean up** after the rollback window, one week by default:
   - drop the YOURLS reader user;
   - delete the YOURLS database and its backups, which hold every visitor address;
   - raise the time to live again.

## Data migration

- **What moves:** every YOURLS link with its keyword, long URL, title and creation time, and the clicks of each imported link:
  - clicks within `CLICK_RETENTION_DAYS` become events with country, referrer host, browser, operating system and device;
  - older clicks become daily counts.

  Link totals equal the YOURLS counters.
- **What does not move:**
  - users and passwords;
  - API signatures;
  - options and plugin data;
  - creator addresses;
  - visitor addresses, full user agents and full referrers;
  - links whose keyword cannot be used (unless `--on-conflict rename`) and their clicks;
  - orphan clicks.
- **How:** the `import-yourls` operator command reads one read-only snapshot of the YOURLS database and writes in batches of 100 links. A failed or interrupted run keeps its committed batches, and running the same command again continues where it stopped.
- **How long:** about 1 minute per 5,000 links with 200,000 clicks on one CPU. The dry run takes as long as the real run, so it gives the estimate for your data.
- **How it is verified:** the report's counts against the frozen YOURLS counts (step 5), and the sample comparison (step 6). In the rehearsal on a test installation, a comparison of every link's keyword, long URL and click count matched YOURLS exactly.
- **Clicks during the DNS change:** clients that still use the old record reach YOURLS until their cached record expires (at most the lowered time to live). Those clicks are counted in YOURLS only. To lose none, have the old server proxy every request to the new machine at the switch, instead of waiting for the time to live.

## Traffic switch

- **Mechanism:** the DNS record of the short domain. Nothing else routes traffic. The new machine serves everything (short links, `/{keyword}+` statistics pages, `/admin`, `/api/v1`) under the same domain.
- **Side by side:** not on purpose. Both systems are reachable for at most the time to live after the change. YOURLS keeps its data unchanged, which keeps the rollback simple.
- **Rehearsed:** on the test installation, the switch and its rollback each took about 1 second at the routing layer. Redirects answered `302` from Shortforge after the switch and `301` from YOURLS after the rollback, for the same keywords and the same long URLs.

## Monitoring during cutover

- **Health:** `GET /healthz` every minute answers `200` with `"database":"ok"` and the release version.
- **Redirects:** from outside, sample the most clicked keywords. Each answers `302` with the right `Location`, and the statistics page `/{keyword}+` shows the clicks rising.
- **Logs** (`docker compose logs shortforge`):
  - no `click.failed` or `click.dropped` lines;
  - `redirect.lookupRefused` and `redirect.lookupSlow` stay absent or rare;
  - no `fatal` or `error` lines.
- **404s:** a sudden rise in 404 answers for real keywords points to skipped keywords. Compare with the import report.
- **Resources:** `docker stats` stays within the memory limits (512 MiB for the application and the database), with no restarts (`docker compose ps`).

## Rollback

- **When:** roll back if any of these hold, and fixing it forward would take longer than the rollback:
  - short links that worked in YOURLS fail on Shortforge (404 for keywords that were imported, or 5xx), and a fix is not at hand within 30 minutes;
  - `/healthz` is not `ok` for more than 5 minutes;
  - the data checks of step 6 or step 7 fail.
- **How:**
  1. Point the DNS record back to the YOURLS server. YOURLS still holds every link it had at the freeze, and it serves again within the time to live.
  2. Let YOURLS users create links again.
  3. Keep Shortforge running but unreachable under the short domain, or stop it with `docker compose stop shortforge`.
- **Data written meanwhile:** links created in Shortforge after the switch, and clicks counted by Shortforge, do not reach YOURLS. Nothing copies data back.
  - Note new links (the Shortforge link list sorted by creation date) and recreate the ones that matter in YOURLS by hand.
  - Clicks counted by Shortforge in that time are lost to YOURLS.
- **Trying again:**
  1. Restore the Shortforge backup of step 2 as in [Backup and restore](../../README.md#backup-and-restore), and end every session.
  2. Fix the cause, then repeat the plan from step 3. A fresh import takes every link and click YOURLS has by then.

  A plain re-run of the import over the old data would skip the links it already has, together with their newer clicks. On the test installation, this path (route back, restore, import again, switch) took 4 seconds plus the import, and the second import again matched YOURLS exactly.

## Communication

- **Before (one week and one day ahead):**
  - tell users of the YOURLS admin interface the freeze time, the new admin address `https://<short domain>/admin` and that they get new accounts;
  - tell owners of API clients the switch time and send the mapping document;
  - name the keywords the dry run skips or renames to whoever published them.
- **During:** a short status message where users look (chat channel or status page) at the freeze, at the switch and when it is done.
- **After:**
  - confirm the switch, with the renamed keywords and their new short URLs;
  - remind API client owners of the old API's end;
  - after the rollback window, confirm that the old data was deleted.

## Release notes

Shortforge 1.0.0 replaces YOURLS. What changes for users and clients:

- **Short links keep working:** imported keywords keep their values, sequential ones too. New links get random keywords of 6 lowercase letters and digits by default.
- **Redirects answer `302`, not `301`:** browsers do not keep them, so a changed long URL takes effect at once.
- **Statistics:** `/{keyword}+` still shows a link's statistics. The YOURLS aggregate page `+all` is gone. Visitor addresses, full user agents and full referrers are no longer stored, only country, referrer host, browser, operating system and device.
- **Breaking: the API.** `yourls-api.php` is gone. Use the Shortforge REST API under `/api/v1` with API keys sent as `Authorization: Bearer` ([mapping](../yourls-api-mapping.md), OpenAPI document at `/api/v1/openapi.json`). Credentials in URLs, signatures, JSONP, XML and plain-text formats are refused.
- **Breaking: users.** YOURLS users and passwords are not carried over. Accounts are created in Shortforge's Users screen, and every user may manage every link.
- **Breaking: plugins.** There is no plugin system, and YOURLS plugins and their data are not carried over.
- **Breaking: skipped keywords.** Reserved words (such as `admin` and `api`), keywords with a dot or a space, and other keywords Shortforge does not allow are skipped or renamed by the import, as its report lists.
