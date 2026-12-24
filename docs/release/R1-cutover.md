# Cutover plan: Shortforge 1.0.0 replaces YOURLS

This plan moves a YOURLS installation to Shortforge 1.0.0 in one switch. Its steps follow the README's [Moving from YOURLS](../../README.md#moving-from-yourls) guide, and this document adds the order, the checks, the timings and the rollback. Commands assume the deployment files of the release in the current directory and the Compose variables in `.env`, as in the README's [Quick start](../../README.md#quick-start).

## Summary

- **What is switched:** the DNS record of the short domain moves from the YOURLS server to the machine where Caddy proxies to Shortforge. There is no period with both systems serving on purpose. Every short link, statistics page and API call goes to Shortforge after the switch.
- **Who:** the operator of the installation runs every step. One person can do it alone. A second person checking the short links from outside is useful but not required.
- **When:** at a quiet hour, at least one old DNS time to live after it was lowered (step 1).
- **How long:**
  - the preparation (steps 1 to 4) takes an hour;
  - the window from freezing YOURLS to the switch takes minutes plus the import time: about 1 minute for 5,000 links with 200,000 clicks on one CPU (measured by the release check), and 2 seconds for 67 links with 287 clicks;
  - the switch itself takes effect within the time to live.

## Preconditions

- [ ] **Release:** CI is green on the release commit. The release check passed, and its `release-check.md` is attached to the release.
- [ ] **Shortforge:** installed from the release assets, checksums checked, running behind Caddy on the new machine. `docker compose exec -T shortforge wget -qO- http://127.0.0.1:3000/healthz` reports `"status":"ok"`, `"database":"ok"` and the release version.
- [ ] **Owner:** the user who will own the imported links exists (setup or the Users screen).
- [ ] **YOURLS version:** YOURLS is 1.8 or later, on MySQL or MariaDB.
- [ ] **Reader:** a `SELECT`-only reader user exists on the YOURLS database, reachable from the import container as the README describes: the network overlay, the host overlay or a tunnel.
- [ ] **Duplicate URLs:** YOURLS allows several keywords for one long URL, Shortforge only with `ALLOW_DUPLICATE_URLS=true`. If YOURLS holds such links and their keywords must keep working, set it before the dry run.
- [ ] **Backups:** YOURLS is backed up, and a Shortforge backup was restored once on a test copy.
- [ ] **TLS:** ports 80 and 443 of the new machine are reachable from the internet. Caddy can only get the certificate for the short domain once the DNS record points to it, and it waits longer and longer between failed attempts, so it is restarted right after the switch (step 8).
- [ ] **API clients:** their owners know the switch time and have moved to the Shortforge API ([mapping](../yourls-api-mapping.md)).

## Steps

Every step is run by the operator unless it names someone else.

1. **Lower the time to live** of the short domain's DNS record to 300 seconds, at least one old time to live before the switch.
   - *Who:* the operator, in the DNS provider.
   - *Check:* `dig +noall +answer <short domain>` shows the new time to live.
2. **Back up Shortforge** as in the README's [Backup and restore](../../README.md#backup-and-restore), under `umask 077`. This backup is the way to undo the import.
   - *Check:* the dump file exists, is not empty and has mode `600`.
   - Note the number of links Shortforge holds now (0 on a new installation): `docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT count(*) FROM links"'`.
3. **Dry run** the import with the command from the README section [Moving from YOURLS](../../README.md#moving-from-yourls), adding `--dry-run`.
   - *Check:* exit code 0. "Links read" equals the number of rows of the YOURLS `url` table.
   - *Check:* every skipped or renamed link in the report is expected and accepted. Reasons include keywords Shortforge does not allow (`keyword_reserved`, `keyword_invalid`, `keyword_taken`), and long URLs it refuses (`url_duplicate`, `url_scheme`, `url_invalid`, `url_too_long`, `short_url_loop`).
4. **Freeze YOURLS:** stop creating links in YOURLS (tell its users; remove their access if you can). Short links keep redirecting on YOURLS until the switch.
   - *Check:* note the row count and the sum of `clicks` of the YOURLS `url` table.
5. **Import** with the same command without `--dry-run`. Its audit line goes to `operator-audit.log`.
   - *Check:* exit code 0. "Links read" equals the noted row count, and "Links imported" plus "Links skipped" equals "Links read".
   - *Check:* "Clicks imported as events", "Clicks folded into daily counts", "Clicks only in link totals" and "Clicks of skipped links" add up to the noted sum of `clicks`, plus what was raised for the links listed under "Totals raised above YOURLS" (their log held more rows than their counter). Orphan clicks are not part of that sum.
   - Then `unset YOURLS_MYSQL_PASSWORD YOURLS_MYSQL_URL` in the shell that ran the import.
6. **Verify the data** before switching:
   - the number of links in Shortforge equals the number noted in step 2 plus "Links imported";
   - for a sample of keywords (the most clicked ones, one whose long URL or title has non-ASCII characters, and every renamed one), the long URL and the click count match YOURLS (the click count may be higher where the total was raised);
   - each sampled keyword redirects, checked inside the container without counting a click: `docker compose exec -T shortforge node -e "fetch('http://127.0.0.1:3000/'+process.argv[1],{method:'HEAD',redirect:'manual'}).then(r=>console.log(r.status,r.headers.get('location')))" <keyword>` prints `302` and the long URL.
   - *If a check fails here,* nothing was switched yet: follow "Rollback before the switch" below.
7. **Remove the import access:** drop the reader user's network path set up for the import.
   - Depending on the route the README describes, that is the `iptables` rules, the extra MySQL `bind-address` or the bridge-only published port, or the SSH tunnel.
   - Keep the reader user until the rollback window ends, so that a retry can read again; set the access up again for a retry.
   - *Check:* the YOURLS database no longer answers from the new machine on that path.
8. **Switch:** change the DNS record of the short domain to the new machine.
   - *Who:* the operator, in the DNS provider.
   - As soon as `dig +short <short domain>` shows the new machine's address, run `docker compose -f compose.yaml -f compose.caddy.yaml restart caddy`, so that Caddy asks for the certificate at once instead of waiting for its next retry.
   - *Check:* `docker compose -f compose.yaml -f compose.caddy.yaml logs caddy` shows the certificate obtained for the short domain.
   - *Check:* from outside, `curl -sI https://<short domain>/<keyword>` answers `302` (YOURLS answered `301`), and `https://<short domain>/healthz` answers `"status":"ok"`.
9. **Watch** for one hour (see Monitoring), then announce the switch as done.
   - *Check:* every monitoring point below holds for the whole hour.
10. **Clean up** after the rollback window, one week by default:
    - drop the YOURLS reader user;
    - delete the YOURLS database and its backups, which hold every visitor address;
    - raise the time to live again.
    - *Check:* the YOURLS database and its backups are gone, and `dig` shows the usual time to live.

## Data migration

- **What moves:** every YOURLS link with its keyword, long URL, title and creation time, and the clicks of each imported link:
  - clicks within `CLICK_RETENTION_DAYS` become events with country, referrer host, browser, operating system and device;
  - older clicks become daily counts.

  Link totals equal the YOURLS counters, or the number of logged clicks where the log holds more rows than the counter.
- **What does not move:**
  - users and passwords;
  - API signatures;
  - options and plugin data;
  - creator addresses;
  - visitor addresses, full user agents and full referrers;
  - skipped links (see step 3 for the reasons) and their clicks;
  - orphan clicks, whose link no longer exists.
- **How:** the `import-yourls` operator command reads one read-only snapshot of the YOURLS database and writes in batches of 100 links. A failed or interrupted run keeps its committed batches, and running the same command again continues where it stopped.
- **How long:** about 1 minute per 5,000 links with 200,000 clicks on one CPU. The dry run takes as long as the real run, so it gives the estimate for your data.
- **How it is verified:** the report's counts against the frozen YOURLS counts (step 5), and the sample comparison (step 6). In the rehearsal on a test installation, a comparison of every link's keyword, long URL and click count matched YOURLS exactly.
- **Clicks during the DNS change:** clients that still use the old record reach YOURLS until their cached record expires (at most the lowered time to live). Those clicks are counted in YOURLS only. To lose none, have the old server proxy every request to the new machine at the switch, instead of waiting for the time to live.

## Traffic switch

- **Mechanism:** the DNS record of the short domain. Nothing else routes traffic. The new machine serves everything (short links, `/{keyword}+` statistics pages, `/admin`, `/api/v1`) under the same domain.
- **Side by side:** not on purpose. Both systems are reachable for at most the time to live after the change. YOURLS keeps its data unchanged, which keeps the rollback simple.
- **Rehearsed:** on the test installation, the switch and its rollback each took about 1 second at the routing layer. Redirects answered `302` from Shortforge after the switch and `301` from YOURLS after the rollback, for the same keywords and the same long URLs.

## Monitoring during cutover

- **Health:** `https://<short domain>/healthz` every minute answers `200` with `"database":"ok"` and the release version.
- **Redirects:** from outside, sample the most clicked keywords. Each answers `302` with the right `Location`, and the statistics page `/{keyword}+` shows the clicks rising.
- **Logs** (`docker compose logs shortforge`, JSON lines):
  - no `click.failed` or `click.dropped` events;
  - `redirect.lookupRefused` and `redirect.lookupSlow` stay absent or rare;
  - no lines with `"level":50` (error) or `"level":60` (fatal).
- **404s:** a sudden rise in 404 answers for real keywords points to skipped keywords. Compare with the import report.
- **Resources:** `docker stats` stays within the memory limits (512 MiB for the application and the database, 128 MiB for Caddy), with no restarts (`docker compose ps`).

## Rollback

### When

Roll back if any of these hold, and fixing it forward would take longer than the rollback:

- short links that worked in YOURLS fail on Shortforge (404 for keywords that were imported, or 5xx), and a fix is not at hand within 30 minutes;
- `/healthz` is not `ok` for more than 5 minutes;
- the data checks of step 6 or step 8 fail.

### Rollback before the switch

When step 5 or step 6 fails, the DNS record still points to YOURLS:

1. Let YOURLS users create links again.
2. Restore the Shortforge backup of step 2 (see "Trying again").
3. Tell the users and API client owners that the switch is postponed.

### Rollback after the switch

1. **Note what Shortforge received since the switch, before anything else:** the links created after the switch (the link list sorted by creation date), and any API keys, users or password changes made in Shortforge. The restore in "Trying again" deletes them.
2. **Point the DNS record back** to the YOURLS server. YOURLS still holds every link it had at the freeze, and it serves again within the time to live.
3. **Let YOURLS users create links again.**
4. **Stop Shortforge** with `docker compose stop shortforge`, or keep it running unreachable under the short domain.
5. **Recreate the new links** that matter in YOURLS by hand. Nothing copies data back. Clicks counted by Shortforge in that time are lost to YOURLS.
6. **Tell the users and API client owners** that the switch was rolled back, and whether the links they created in Shortforge were moved to YOURLS.

### Trying again

1. Restore the Shortforge backup of step 2 as in the README's [Backup and restore](../../README.md#backup-and-restore), and end every session.
2. Repeat every revocation of an API key, deletion of a user and password reset made in Shortforge since step 2: the restore brought them back.
3. Fix the cause, then repeat the plan from step 2. A fresh import takes every link and click YOURLS has by then.

A plain re-run of the import over the old data would skip the links it already has as `already_imported`, together with their newer clicks. On the test installation, this path (route back, restore, import again, switch) took 4 seconds plus the import, and the second import again matched YOURLS exactly.

## Communication

- **Before (one week and one day ahead):**
  - tell users of the YOURLS admin interface the freeze time, the new admin address `https://<short domain>/admin` and that they get new accounts;
  - tell owners of API clients the switch time and send the mapping document;
  - name the links the dry run skips or renames to whoever published them.
- **During:** a short status message where users look (chat channel or status page) at the freeze, at the switch and when it is done.
- **After:**
  - confirm the switch, with the renamed keywords and their new short URLs;
  - remind API client owners of the old API's end;
  - after the rollback window, confirm that the old data was deleted;
  - after a rollback, send the messages of the rollback steps instead.

## Release notes

Shortforge 1.0.0 replaces YOURLS. What changes for users and clients:

- **Short links keep working:** imported keywords keep their values, sequential ones too. New links get random keywords of 6 lowercase letters and digits by default.
- **Redirects answer `302`, not `301`:** browsers do not keep them, so a changed long URL takes effect at once.
- **Statistics:** `/{keyword}+` still shows a link's statistics. The YOURLS aggregate page `+all` is gone. Visitor addresses, full user agents and full referrers are no longer stored, only country, referrer host, browser, operating system and device.
- **Breaking: the API.** `yourls-api.php` is gone. Use the Shortforge REST API under `/api/v1` with API keys sent as `Authorization: Bearer` ([mapping](../yourls-api-mapping.md), OpenAPI document at `/api/v1/openapi.json`). Credentials in URLs, signatures, JSONP, XML and plain-text formats are refused.
- **Breaking: users.** YOURLS users and passwords are not carried over. Accounts are created in Shortforge's Users screen, and every user may manage every link.
- **Breaking: plugins.** There is no plugin system, and YOURLS plugins and their data are not carried over.
- **Breaking: skipped links.** The import skips or renames some links, as its report lists:
  - reserved words, such as `admin` and `api`;
  - keywords with a dot or a space;
  - a second keyword for the same long URL, unless `ALLOW_DUPLICATE_URLS=true`;
  - long URLs Shortforge refuses.
