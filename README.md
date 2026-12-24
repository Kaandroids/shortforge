# Shortforge

Shortforge is a self-hostable URL shortener: one Node.js application and one PostgreSQL database, run with Docker Compose.

Shortforge is an unofficial rewrite of [YOURLS](https://yourls.org) in TypeScript. It is not affiliated with or endorsed by the YOURLS project. We credit YOURLS for the idea and the experience it gave its users; Shortforge shares no code or logo with it. See [ADR 0001](docs/adr/0001-independent-mit-licensed-rewrite.md).

## Status

Shortforge shortens links, redirects them, records privacy-friendly statistics, has an admin app and a REST API, and imports links and clicks from YOURLS. Each release is listed on the [releases page](https://github.com/kaandroids/shortforge/releases) with its notes, the image digest and an SBOM; this README describes the release whose tag it belongs to.

## Requirements

- A Linux machine with 2 GB of memory.
- Docker Engine 27 or later, with IPv6 in the kernel (see [Running behind a proxy](#running-behind-a-proxy) if it has none).
- Docker Compose 2.24 or later.
- A domain name pointing at the machine, for TLS.

Nothing else: no PHP, no PHP extensions and no database server of your own. PostgreSQL runs in its own container.

## Quick start

These steps run the published image behind Caddy, which gets a TLS certificate for your domain. Set `v` to the release you want (see the releases page), download its deployment files from the release into a new folder and check them against the release's `SHA256SUMS`:

```sh
v=1.0.0
mkdir shortforge && cd shortforge
base="https://github.com/kaandroids/shortforge/releases/download/v$v"
for f in SHA256SUMS compose.yaml compose.caddy.yaml Caddyfile env.example 10-shortforge-role.sh; do
  curl --proto '=https' -fsSLO "$base/$f"
done
sha256sum -c --ignore-missing SHA256SUMS
mkdir initdb && mv 10-shortforge-role.sh initdb/
(umask 077 && cp env.example .env)
chmod 600 .env
```

`sha256sum` must print `OK` for each of the five files; stop if it does not. The release names the example file `env.example`, because GitHub renames release files whose name starts with a dot. Download the files with your usual permissions, as above, and create only `.env` under `umask 077`: the database and Caddy containers must be able to read the init script and the `Caddyfile`.

Fill in `.env`:

- `PUBLIC_URL`: the address of your site, such as `https://links.example.com`;
- `SHORTFORGE_DOMAIN`: the same domain without the scheme, such as `links.example.com`;
- `POSTGRES_PASSWORD` and `SHORTFORGE_DB_PASSWORD`: run `openssl rand -hex 32` once for each;
- `SHORTFORGE_VERSION`: the release, the same as `v` above. To pin the exact image, add its digest from the release notes: `SHORTFORGE_VERSION=1.0.0@sha256:...`.

The other values can stay as they are; `DATABASE_URL` in `.env` is used only for development (see [Configuration](#configuration)). Then start the stack:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d
```

Only Caddy listens publicly, on ports 80 and 443; the override leaves the application's own port unpublished, and PostgreSQL is never published. Without the override, the application listens on `127.0.0.1:3000`, on this machine only. `/admin` is the admin app and `GET /healthz` reports the version, the database state and the client address as the application sees it.

Every later `docker compose up` and `docker compose pull` takes the same two `-f` options, or the application loses its proxy settings; `logs`, `exec`, `run`, `stop` and `start` work without them, as in the examples below. Without Caddy (for example behind a proxy you already run), leave out both `-f` options and `compose.caddy.yaml`, and set `TRUST_PROXY` (see [Running behind a proxy](#running-behind-a-proxy)).

To build the image from a clone instead, for example before a release exists, use `docker compose -f compose.yaml -f compose.dev.yaml up -d --build` in the clone (see [Development](#development)).

## First-run setup

While no user exists, the application writes a one-time setup token to its log. Read it with:

```sh
docker compose logs shortforge | grep setup.token
```

The line is JSON with `"event":"setup.token"` and the token in its `token` field. Open `https://<your domain>/admin`, which leads to the setup screen, enter the token, the site name and the first username and password, then sign in. The token works once. If you missed it, restart the container (`docker compose restart shortforge`): each start without a user makes a new token.

## Configuration

The application reads these eleven variables from its environment, and nothing else: there is no configuration file. Unset and empty both mean the default. A missing or invalid value stops the start with one message that names every faulty variable and never shows a value. In Compose, set them in `.env`; `compose.yaml` passes each one to the application, except `DATABASE_URL`, which it builds itself.

<!-- configuration:start -->

| Variable               | Default  | Meaning                                                                                                                                                                                                                                          |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUBLIC_URL`           | required | The public address of the site: an `http` or `https` origin without a path, query or fragment (a trailing slash is removed). Short URLs are built from it. With `http` on a host other than localhost, startup warns that cookies are not secure |
| `DATABASE_URL`         | required | The PostgreSQL connection string (`postgres://` or `postgresql://`). Compose builds it from `SHORTFORGE_DB_USER`, `SHORTFORGE_DB_PASSWORD` and `POSTGRES_DB`; the value in `.env` is for `pnpm dev` and the tests                                |
| `SITE_TIMEZONE`        | `UTC`    | The IANA time zone of the statistics' days and of the dates in the admin app, such as `Europe/Berlin`                                                                                                                                            |
| `CLICK_RETENTION_DAYS` | `180`    | Days a click event is kept, 0 to 3650; older events are deleted once a day. `0` keeps them for ever. Daily counts are kept as long as the link                                                                                                   |
| `PUBLIC_STATS`         | `true`   | `true` shows each link's statistics at its short URL followed by `+`; `false` answers 404 there                                                                                                                                                  |
| `ALLOW_DUPLICATE_URLS` | `false`  | `true` gives a long URL a new short link each time; `false` answers with its existing link                                                                                                                                                       |
| `KEYWORD_LENGTH`       | `6`      | The length of generated keywords, 1 to 100                                                                                                                                                                                                       |
| `TRUST_PROXY`          | `none`   | Comma-separated addresses or CIDR ranges of the proxies whose `X-Forwarded-For` is believed; `none`, also when unset, trusts no proxy. `*` and `true` are refused. See [Running behind a proxy](#running-behind-a-proxy)                         |
| `CORS_ORIGINS`         | empty    | Comma-separated origins (such as `https://app.example.com`) whose pages may call the API from a browser; `*` is refused                                                                                                                          |
| `HOME_URL`             | empty    | Where a visit to the bare domain (`/`) is redirected; empty sends it to the admin app                                                                                                                                                            |
| `LOG_LEVEL`            | `info`   | `fatal`, `error`, `warn`, `info`, `debug` or `trace`                                                                                                                                                                                             |

<!-- configuration:end -->

Compose itself reads these, from `.env` (`YOURLS_NETWORK` from the command line of an import); the application never sees them:

<!-- compose-variables:start -->

| Variable                 | Meaning                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER`          | The maintenance superuser of PostgreSQL (`postgres`), for backups, restores and the first initialisation; never used by the application                       |
| `POSTGRES_PASSWORD`      | Its password: `openssl rand -hex 32`                                                                                                                          |
| `POSTGRES_DB`            | The database name (`shortforge`)                                                                                                                              |
| `SHORTFORGE_DB_USER`     | The application's own database role (`shortforge`); its name must differ from `POSTGRES_USER` (see [Security of the deployment](#security-of-the-deployment)) |
| `SHORTFORGE_DB_PASSWORD` | Its password: `openssl rand -hex 32`, at least 32 hexadecimal characters                                                                                      |
| `SHORTFORGE_VERSION`     | The release to run, such as `1.0.0`, optionally with the image digest (`1.0.0@sha256:...`). Required; changing it is how you upgrade                          |
| `SHORTFORGE_DOMAIN`      | The domain Caddy serves and gets a certificate for (only with `compose.caddy.yaml`)                                                                           |
| `YOURLS_NETWORK`         | The Docker network of a YOURLS database to import from (only with `compose.import-network.yaml`, see [Moving from YOURLS](#moving-from-yourls))               |

<!-- compose-variables:end -->

The importer reads two more, from the environment of the one-off container, never from `.env` (see [Importing from YOURLS](#importing-from-yourls)):

| Variable                | Meaning                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `YOURLS_MYSQL_URL`      | The YOURLS database, `mysql://USER@HOST[:PORT]/DATABASE[?ssl=required\|verify[&ssl-ca=PATH]]`, without a password |
| `YOURLS_MYSQL_PASSWORD` | The password of that database user                                                                                |

## Running behind a proxy

The application learns a visitor's address from the `X-Forwarded-For` header, but only when the connection comes from a proxy listed in `TRUST_PROXY`. While it is unset, no proxy is trusted, the header is ignored and startup writes a warning. The address is used for rate limits and is never stored or logged.

- **With the Caddy override** (`compose.caddy.yaml`), Caddy has the fixed addresses `10.213.0.2` and `fd5f:213::2` on its own `proxy` network, which has IPv6 so that a visitor keeps their own address, and the override sets `TRUST_PROXY=10.213.0.2,fd5f:213::2`. Caddy is the only proxy the application trusts. Host processes reach the application from the bridge gateway `10.213.0.1`, which is not trusted, so they cannot pretend to be someone else. If `10.213.0.0/29` or `fd5f:213::/64` collides with a network of yours, change the subnets, the addresses and `TRUST_PROXY` together. On a host with IPv6 turned off in the kernel, remove the IPv6 lines of the override and the IPv6 entry of `TRUST_PROXY`.
- **Logs.** Caddy's access log is off. The `Caddyfile` filters Caddy's own lines (errors, TLS): client addresses are masked to IPv4 /16 and IPv6 /32, and the query string and the request headers are removed, so the proxy keeps no raw address either. Do not turn on `debug` logging, which writes raw addresses into the message text. It also gives a client 30 seconds to send a request body and keeps idle connections to the application for 60 seconds.
- **With another proxy**, keep its idle timeout towards the application shorter than the application's keep-alive timeout of 75 seconds, or it will reuse connections the application has closed and answer 502 to some POST requests (nginx `keepalive_timeout` and the 60 s default of an AWS load balancer fit). Set `TRUST_PROXY` to that proxy's address or range, as narrow as you can. The default, `none`, trusts no proxy: the application ignores `X-Forwarded-For`, so a client cannot choose its own address, but every visitor then counts with the proxy's address until you set it. The wildcards `*` and `true` are refused.
- **With Caddy installed on the host** instead of the override, run `compose.yaml` alone and point Caddy at `127.0.0.1:3000`. The application then sees Caddy's connections coming from the gateway address of the Compose network: run `curl -s http://127.0.0.1:3000/healthz` on the host and read `clientAddress`. Set `TRUST_PROXY` to that one address and nothing wider.
- **With a CDN in front of Caddy**, list the CDN's published address ranges in Caddy's `trusted_proxies` server option, so that Caddy passes on the visitor's address. Otherwise every visitor gets the CDN's address, shares its rate limit counters and gets its country in the statistics. Country headers of a CDN are never read.
- **After any change** to the proxy, `TRUST_PROXY` or the networks, check `/healthz` as below.
- **Check it.** `GET /healthz` shows the address the application resolved for your request, and whether it came through a trusted proxy:

  ```sh
  curl -s https://links.example.com/healthz
  # {"status":"ok","version":"...","database":"ok","clientAddress":"203.0.113.7","viaTrustedProxy":true}
  ```

  `clientAddress` should be your own public address and `viaTrustedProxy` should be `true`. If you see the proxy's address instead, `TRUST_PROXY` does not include the proxy, and every visitor shares one rate limit counter. If `viaTrustedProxy` is `false` while a proxy is in front, the proxy is not sending `X-Forwarded-For` or is not trusted.

- **Do not trust more than you need.** A wide `TRUST_PROXY` lets anyone who can reach the application through a trusted range send a made-up `X-Forwarded-For` and choose the address that is counted: they can dodge the rate limits or use up someone else's. Never publish the application's own port on a public interface while a wide range is trusted; the Compose files publish it on `127.0.0.1` only.

## Security of the deployment

The Compose files run with least privilege ([ADR 0029](docs/adr/0029-least-privilege-compose-deployment.md)). They need Docker Engine 27 or later and Compose 2.24 or later.

- **Two database roles.** `POSTGRES_USER` (`postgres` in `.env.example`) is the maintenance superuser, for backups, restores and the first initialisation. The application connects as `SHORTFORGE_DB_USER`, its own role: owner of `POSTGRES_DB`, not a superuser, with no right to create roles or databases and no access to other databases. `initdb/10-shortforge-role.sh` creates it once, on an empty database volume. The script is mounted read-only, reads the password through the environment (never through a command line), and refuses a role named like the superuser and a password that is not at least 32 hexadecimal characters (`openssl rand -hex 32`). When it refuses, the database container stops and restarts but never becomes healthy (its healthcheck needs the application's role); read the reason with `docker compose logs db`, then remove the half-initialised volume with `docker compose down -v` and start again. A database volume made before this role existed has none: see _Upgrading from an earlier installation_ below.

**Upgrading from an earlier installation** (one that connected as `POSTGRES_USER`). The existing volume has no application role, so it is recreated:

1. Back up with the old superuser, leaving out owners and privileges: `umask 077 && docker compose exec -T db pg_dump --no-owner --no-privileges -U <old POSTGRES_USER> <POSTGRES_DB> > backup.sql`.
2. `docker compose down -v` (this removes the database volume).
3. In `.env`, set `POSTGRES_USER=postgres`, add `SHORTFORGE_DB_USER` and `SHORTFORGE_DB_PASSWORD` (`openssl rand -hex 32`) and set `SHORTFORGE_VERSION`. Do not reuse the old `POSTGRES_USER` as `SHORTFORGE_DB_USER`: the script refuses equal names, and a role that already owns objects in a restored dump is not the clean application role.
4. `docker compose up -d db` and wait until it is healthy. Restore as the application's role, so that it owns every schema, table and sequence the dump creates: `docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$SHORTFORGE_DB_USER" -d "$POSTGRES_DB"' < backup.sql`. `docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\dt public.*"'` then shows `SHORTFORGE_DB_USER` as the owner of every table.
5. `docker compose up -d`, and check that `GET /healthz` answers `"database":"ok"` and your links are there. Then delete `backup.sql` (`rm backup.sql`), or keep it as you keep your other backups.

- **Only the variables each service needs.** The application receives its own settings, never the superuser password. The database receives only its own variables.
- **Hardened containers.** Every service runs with a read-only file system (and small, size-limited temporary file systems where it needs them), with all Linux capabilities dropped, `no-new-privileges` and a limit on processes. PostgreSQL gets back the five capabilities its entrypoint needs to prepare its directories and switch to its own user; Caddy gets back `NET_BIND_SERVICE`. Memory is limited to 512 MB for the application and the database and 128 MB for Caddy. A program that needs a writable path outside its volumes fails; report it.
- **A pinned version.** `SHORTFORGE_VERSION` is required. Add `@sha256:...` from the release notes (`1.0.0@sha256:...`) to pin the exact image. The image holds no npm, npx, yarn or corepack, and CI scans it for known vulnerabilities on every pull request.
- **Keep `.env` private.** Create it with `umask 077` and keep it at `chmod 600`; it holds passwords.

## Operator commands

The image runs `shortforge` with a command. `serve` is the default; the others run once and stop. Run them in a one-off container of the Compose stack, with `-T` when you pipe input:

| Command                                           | What it does                                                                                                                                                                                        | Exit codes                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `migrate`                                         | Applies the pending database migrations (the server does this at start too) and prints the name of each one on stdout, or `Nothing to apply`                                                        | 0 done, 1 failed                                                                    |
| `user:reset-password USERNAME [--password-stdin]` | Sets a new password, ends every session of the user and keeps their API keys                                                                                                                        | 0 done, 1 failed (unknown user, password refused), 2 wrong arguments or no terminal |
| `import-yourls ARGS`                              | Imports links and clicks from a YOURLS database; everything after the name goes to the importer (see [Importing from YOURLS](#importing-from-yourls) and [Moving from YOURLS](#moving-from-yourls)) | 0 done, 1 failed, 2 wrong arguments                                                 |
| `help`                                            | Prints the usage on stdout                                                                                                                                                                          | 0                                                                                   |

An unknown command, or extra arguments to `serve`, `migrate` or `help`, print the usage on stderr and exit with 2.

The commands print their result on stdout. Their log lines and audit events (such as `user.password_reset`, with the actor `operator`) are JSON lines on stderr, and a container started with `docker compose run --rm` is removed together with its log. To keep the audit events, append stderr to a file that only you can read, and still see it in the terminal:

```sh
umask 077
touch operator-audit.log
docker compose run --rm -T shortforge migrate 2> >(tee -a operator-audit.log >&2)
```

Set a new password. Without `--password-stdin` the command asks twice on the terminal and shows nothing while you type; Ctrl-C cancels. The password is never an argument, so it is not in the process list or the shell history:

```sh
docker compose run --rm shortforge user:reset-password alice 2> >(tee -a operator-audit.log >&2)
```

With a terminal (no `-T`), Docker gives the container a pseudo-terminal that merges stderr into stdout, so the `2>` redirect does not capture the audit line `user.password_reset`. When the audit log matters, use `-T` with `--password-stdin`. To read the password from a script, or to keep the audit line, pass one line of at most 4 KiB on stdin and leave the terminal out with `-T` (`--password-stdin` refuses a terminal):

```sh
read -rs P
printf '%s\n' "$P" | docker compose run --rm -T shortforge user:reset-password alice --password-stdin \
  2> >(tee -a operator-audit.log >&2)
unset P
```

`read -rs` takes the password without echo and `printf` is a shell builtin, so the password is in no file, no process list and no shell history.

The password follows the rule of the sign-in screen (12 to 128 characters). An unknown user is refused before the password is read.

### Importing from YOURLS

`import-yourls` copies the links and clicks of a YOURLS 1.8 or later database (MySQL or MariaDB) into Shortforge. It reads YOURLS in one read-only transaction and never changes it. [Moving from YOURLS](#moving-from-yourls) walks through a whole move; this is the command itself.

| Argument                     | Meaning                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--owner USERNAME`           | Required. The Shortforge user every imported link belongs to; the user must exist                                                                            |
| `--mysql-url URL`            | The YOURLS database, `mysql://USER@HOST[:PORT]/DATABASE[?ssl=required\|verify[&ssl-ca=PATH]]`; else `YOURLS_MYSQL_URL`. Never with a password: it is refused |
| `--prefix P`                 | The YOURLS table prefix, `yourls_` by default; may be empty                                                                                                  |
| `--dry-run`                  | Run every rule and print the report, write nothing                                                                                                           |
| `--on-conflict skip\|rename` | A link whose keyword cannot be used here (taken, reserved or invalid) is skipped (default) or gets a new random keyword                                      |
| `--batch-size N`             | Links per database transaction, 1 to 1,000 (default 100)                                                                                                     |

The password comes only from the environment variable `YOURLS_MYSQL_PASSWORD`. Type it without echo into your shell and pass both variables by name with `-e`, so that no value appears on a command line, in the process list or in the shell history, and unset them afterwards. For a YOURLS database on another machine:

```sh
umask 077
read -rs YOURLS_MYSQL_PASSWORD && export YOURLS_MYSQL_PASSWORD
export YOURLS_MYSQL_URL='mysql://yourls_reader@db.example.com/yourls?ssl=verify'
docker compose run --rm -T -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD \
  shortforge import-yourls --owner alice --dry-run 2> >(tee -a operator-audit.log >&2)
unset YOURLS_MYSQL_PASSWORD YOURLS_MYSQL_URL
```

Give the importer a database user with `SELECT` on the two tables `yourls_url` and `yourls_log` and nothing else; the options table and the YOURLS users are never read.

To reach a YOURLS database on this host or on a Docker network of this host, download `compose.import.yaml` or `compose.import-network.yaml` of your release the same way as the files of the quick start (they are listed in its `SHA256SUMS`), and add it with `-f` (see [Moving from YOURLS](#moving-from-yourls)).

`docker compose run --rm` removes its container when the run ends. If a run was killed or the terminal closed, check `docker ps -a` for a leftover `shortforge-run-...` container and remove it with `docker rm -f`: its settings hold the YOURLS password.

- **Encryption.** A remote database needs `ssl=verify`: the connection is encrypted and the server's certificate and host name are checked against the trusted authorities, or against your own authority with `ssl-ca=/run/yourls-ca.pem` and `-v /path/to/ca.pem:/run/yourls-ca.pem:ro` on the `run` command. `ssl=required` encrypts without checking the certificate, so it is accepted only for local hosts. The URL may then name only a loopback or private address, `localhost`, `host.docker.internal` or a host name without a dot (a Docker service on the network the import joins); before connecting, the importer resolves the host and refuses unless every address it resolves to is a loopback or private address, because a name without a dot can also reach a remote machine through the resolver's search domains. Without `ssl` the connection is not encrypted; use that only on the same machine, on a Docker network or through an SSH tunnel: the importer refuses it, before connecting, when the host resolves to a public address. Without `ssl=verify`, the importer connects only to the addresses it resolved and checked.
- **The server's public key.** A MySQL account using `caching_sha2_password`, reached without TLS, may need the server's public key to send the password. The importer asks the server for it only from local hosts: when every address the host resolves to is a loopback or private address, as for `ssl=required` above. A remote host without `ssl` is refused before the importer connects, with a message that names `ssl=verify`. "Private" includes the addresses of a LAN and of the private networks of cloud providers: traffic there is not encrypted without `ssl=verify`, so use `ssl=verify` on any network you do not control. A server that asks for the password in clear text gets nothing, and the run stops.
- **Dry run first.** `--dry-run` runs every batch exactly as a real run and rolls it back, so its report shows the numbers the real run will give, but it takes about as long. It still uses up link ids: rolled-back rows consume their sequence values, so the ids of later links have a gap. The random keywords it shows for renamed links are not the ones the real run draws.
- **Back up first.** Back up Shortforge before the real run (see [Backup and restore](#backup-and-restore)); restoring that backup is how you undo an import. Batches already committed stay when a run stops on an error or on Ctrl-C; run the same command again to continue, and links already imported are skipped.
- **Report and audit.** The report is printed on stdout and lists skipped and renamed links by keyword. Each run that gets past its arguments and the start-up checks writes one audit event `import.completed` on stderr, with the counts, whether it was a dry run and how it ended, and never a keyword, URL, host or database name; the command above appends it to `operator-audit.log`. Exit codes: 0 when the run finished (skipped links are reported, not an error), 1 when it stopped, 2 for wrong arguments, before anything is connected.
- **Privacy.** The address, user agent and referrer of each YOURLS click are held in memory only while the click is converted into the same coarse fields a live click gets (see [Privacy and GDPR](#privacy-and-gdpr)); they are never stored, logged or printed. The YOURLS database and its backups still hold them: delete both once the move is done.

## Upgrade and rollback

`docker compose pull` alone never moves an installation to a new release: the version is pinned in `.env`.

1. Read the release notes of every release between yours and the new one.
2. Take a backup (see [Backup and restore](#backup-and-restore)) and keep it until the new version has run for a while.
3. Set `SHORTFORGE_VERSION` in `.env` to the new release, optionally with the image digest from the release notes (`1.0.0@sha256:...`) to pin the exact image.
4. Pull and restart; the application applies its database migrations when it starts:

   ```sh
   docker compose -f compose.yaml -f compose.caddy.yaml pull && docker compose -f compose.yaml -f compose.caddy.yaml up -d
   ```

5. Check `GET /healthz`: it shows the new version and `"database":"ok"`.

If you run a proxy other than the Caddy override, set `TRUST_PROXY` to its address before upgrading and check `viaTrustedProxy` on `GET /healthz` afterwards: an unset `TRUST_PROXY` now trusts no proxy, so every visitor counts with the proxy's address.

To roll back, set `SHORTFORGE_VERSION` back to the previous release, stop the application and restore the backup taken in step 2 with the first two restore commands below, then run step 4 instead of starting the stopped container: an older version refuses to start on a database holding a migration it does not know, and the newer container would migrate the restored database again.

## Backup and restore

Backups and restores use the maintenance superuser `POSTGRES_USER` inside the database container, not the application's role. A backup holds personal data (see [Privacy and GDPR](#privacy-and-gdpr)), so create it readable only by you:

```sh
umask 077
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump
```

Copy the file off the machine, encrypted (for example with `age -r <recipient> shortforge.dump > shortforge.dump.age` or `gpg --encrypt`), and keep it no longer than you need. To restore it, stop the application, load the dump in one transaction (it replaces every table it holds), and start the application again:

```sh
docker compose stop shortforge
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --single-transaction' < shortforge.dump
docker compose start shortforge
```

Whatever was created after the backup is gone after the restore, and the sessions, API keys and passwords are as they were in the backup. End every session at once, before starting the application again or right after:

```sh
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM sessions"'
```

Then repeat every revocation of an API key, deletion of a user and password reset made since the backup was taken: the restore brought those keys, users and passwords back. A restore into a fresh installation works the same way: start the stack once, with the same `SHORTFORGE_DB_USER` as the old one, so that the database and its roles exist, then run the three commands.

## Using Shortforge

Signed-in users create, edit and delete short links, and every user may edit and delete every link. Without a keyword, one is generated; `KEYWORD_LENGTH` sets its length. A long URL that already has a short link answers with that link, unless `ALLOW_DUPLICATE_URLS` is on. The words `admin`, `api`, `assets`, `healthz`, `livez`, `readyz`, `metrics`, `static`, `setup`, `robots.txt` and `favicon.ico`, and anything that starts with a dot, are never keywords. Each user, with sessions and API keys together, may create 60 links a minute.

Titles are fetched only from public addresses, on ports 80 and 443 ([ADR 0027](docs/adr/0027-title-fetch-address-policy-and-pinning.md)). Do not run Shortforge behind a NAT64 gateway that uses its own prefix, or block that prefix at the firewall: such addresses map private IPv4 addresses to IPv6 addresses that look public, and the check cannot recognise them.

### Bookmarklet and shortening by typing

The Tools page in the admin area has one bookmarklet. Drag its button to your bookmarks bar; on any page, select it to open the quick-shorten form in a new tab, filled with that page's address and title. The form creates a link only when you select Shorten, and the page you came from never sees it (the tab opens with `noopener`). The bookmarklet holds no password, key or session: it only carries the site address from `PUBLIC_URL` and, when run, the address and title of the current page. If you cannot drag it, copy the code from the page and paste it as the address of a new bookmark. Selecting the button on the Tools page itself does nothing.

You can also type the short domain in front of any address, for example `https://short.example/https://example.com/page`. That opens the same form with the address filled in, query string included, and it also creates nothing until you confirm. You must be signed in; otherwise you are sent to the sign-in page and back.

### API

Create an API key on the Account screen, then call the link endpoints under `/api/v1`. A key needs no `Origin` header; a browser session does.

```sh
read -rs SHORTFORGE_KEY
printf 'Authorization: Bearer %s\n' "$SHORTFORGE_KEY" | curl -H @- -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}' https://short.example/api/v1/links
```

The key goes to `curl` on its standard input (`-H @-`), so it is not on the command line or in the process list.

The answer is `201` with the new link, or `200` with the existing link when the URL already has one. Read, edit and delete a link by its id with `GET`, `PATCH` and `DELETE` on `/api/v1/links/{id}`; `GET /api/v1/links/expand?shortUrl=...` (or `?keyword=...`) finds a link from its short URL. The OpenAPI document is at `/api/v1/openapi.json`. If you call YOURLS today, [the mapping from the YOURLS API](docs/yourls-api-mapping.md) names the Shortforge call for each of its calls.

### Short links and statistics

A visitor who opens `https://short.example/abc` is sent on with a `302` redirect to the long URL. The answer is never cached (`Cache-Control: private, no-store`), carries `X-Robots-Tag: noindex` and has no body, so editing or deleting a link takes effect at once. Keywords are case-sensitive: `Abc` and `abc` are two links. A trailing slash and a query string are ignored, and the query string is not passed on to the long URL. An unknown or malformed address gets a small 404 page, and while the database is unreachable a redirect answers `503`.

Every `GET` that redirects counts one click, recorded after the answer has been sent. `HEAD` requests are not counted. Crawlers and other bots are counted like anyone else, and nothing switches recording off. At most 10 clicks a minute are counted for one address on one link, so a single address cannot inflate a count quickly; the visitor is still redirected. Under a very heavy load (more than 1,000 clicks waiting to be written) further clicks are dropped and counted in one log line a minute (`click.dropped`); a click that fails to be written is logged as `click.failed` with its keyword and link id and not retried. The server waits up to 2 seconds for waiting clicks when it stops.

The address behind a click is the connection's address, or the one in `X-Forwarded-For` when the connection comes from a proxy listed in `TRUST_PROXY` (see [Running behind a proxy](#running-behind-a-proxy)). No header of a CDN is read.

Opening `https://short.example/abc+` shows the public statistics page of the link, with no sign-in. It is sent with `no-store` and `noindex`, counts no click, and answers the same 404 page as an unknown keyword when `PUBLIC_STATS` is `false` or the link does not exist. Typing `https://short.example/https://example.com/page?a=1` in front of a long URL opens the quick-shorten form of the admin app with that URL filled in (after sign-in); nothing is created by the request, and the address is never written to a log. No page of Shortforge may be shown in a frame (`frame-ancestors 'none'`).

### Abuse

A short link is an open redirect by nature: anyone with an account can create links that carry your domain's reputation, so give accounts only to people you trust. To find every link to a reported target, search the link list by URL. Delete a reported link and it stops redirecting at once; nothing is cached. Rate limits for the public paths need a module of your reverse proxy (for Caddy, a third-party module such as `caddy-ratelimit` and a custom build). For sizing: one redirect costs one indexed lookup of about a millisecond, so the reference machine serves hundreds of redirects a second, far above a few thousand a day.

The cap of 10 clicks a minute is per address, so someone with many addresses can still inflate a count; the counts are not proof of reach. At most 4 keyword lookups run at once, and at most 64 more wait for their turn in arrival order; beyond that a visitor gets the `503` page at once. One client with many requests can fill that list for everyone, so rate-limit the public paths in your proxy. Refused lookups are counted in one log line a minute (`redirect.lookupRefused`), and together with the lookups over the time limit in `redirect.lookupSlow`. Every database statement of the application ends after 5 seconds, and a redirect waits at most 3 seconds for its lookup, its turn included, before it answers `503`.

### Checking the redirect time

`pnpm exec tsx scripts/latency.ts https://short.example some-keyword` sends 50 requests a second for 20 seconds, each from its own address, and fails when the 95th percentile of the answer time is 50 ms or more. Run it on the server's host or close to it: from far away it measures the network too, not only the server. The end-to-end suite runs the same measurement against the built image, and also checks the server's own timings and that every click was recorded.

### Short links can be guessed

A short link is not a secret. Random keywords make guessing harder but not impossible, more so when they are short: keep `KEYWORD_LENGTH` at 6 or more, and do not shorten links to documents that must stay private.

## The country database

Shortforge finds the country of a click with the free "IP to Country Lite" database of [DB-IP](https://db-ip.com), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The file is downloaded once, when the image is built, checked against a SHA-256 checksum and looked up in memory; the running application never contacts DB-IP or any other host. The About screen shows the release month and the attribution, and the third-party list includes the database.

The month, the URL, the checksum and a probe address with its expected country are pinned in `scripts/country-db.json`. The build fails when the checksum differs or when the probe address resolves to another country. A build without the file (for example `pnpm dev`) starts with a warning and records clicks without a country.

### Updating the country database

DB-IP publishes a new file each month at `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz`.

1. Download the new file and compute its checksum: `shasum -a 256 dbip-country-lite-YYYY-MM.mmdb.gz`.
2. Change `month`, `url` and `sha256` in `scripts/country-db.json`, and keep or change the probe (an address with a stable country, such as `8.8.8.8`, which is in the United States).
3. Run `docker build .` (or `pnpm exec tsx scripts/fetch-country-db.ts scripts/country-db.json /tmp/country.mmdb`) to check the pin, and open one pull request with the change.

DB-IP removes old monthly files after some time, so a build of an old pin can start to fail with a download error. CI downloads the file again on every image build that misses the Docker cache, so a vanished file shows up there first; the fix is a newer pin.

## Rate limits

The limits are fixed in the code, not configuration ([ADR 0011](docs/adr/0011-built-in-rate-limiting.md)). They are counted in memory, so a restart resets them. An IPv6 client counts by its /64; a limit "per network" counts IPv6 by its /48. A caller over a limit gets `429` with `Retry-After` and a Problem Details body.

| What                                   | Limit                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API calls with an API key or a session | 600 a minute per key or session                                                                                                                                                                                                                                                                                                                        |
| API calls without credentials          | 120 a minute per address, together (sign-in, the site name, the public statistics figures, the OpenAPI document, setup)                                                                                                                                                                                                                                |
| All API calls of one address           | 1,200 a minute                                                                                                                                                                                                                                                                                                                                         |
| Link creation                          | 60 a minute per user, sessions and API keys together                                                                                                                                                                                                                                                                                                   |
| Sign-in                                | 10 attempts in 15 minutes per address, 100 per network, and 10 wrong passwords per username (the password checks of sensitive actions count too); past that, 10 more attempts per username are checked from networks without wrong passwords, so a correct password from such a network still signs in, and then all are refused until the window ends |
| First-run setup                        | 10 attempts in 15 minutes per address                                                                                                                                                                                                                                                                                                                  |
| Recorded clicks                        | 10 a minute per address and link; further visits are still redirected but not counted                                                                                                                                                                                                                                                                  |

Redirects themselves and the public statistics page are not limited; use your reverse proxy for that (see [Abuse](#abuse)).

## Privacy and GDPR

Shortforge is built to record as little as it can ([ADR 0008](docs/adr/0008-privacy-friendly-analytics.md)). You run it, so you are the controller of what it stores; this section tells you what that is.

**What is stored, and for how long**

| Data                                                                                                     | Kept                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Click events: the time, the country, the referrer's host, the browser and system family, the device type | `CLICK_RETENTION_DAYS` days (180 by default), then deleted within a day; for ever with `0`              |
| Daily click counts per link                                                                              | As long as the link exists                                                                              |
| Users: username, password hash, time of the last sign-in                                                 | Until the user is deleted                                                                               |
| Sessions                                                                                                 | Until they expire (30 days after their last use, 90 days at most) or the user signs out                 |
| API keys: name, hash, first characters, time of the last use                                             | Until the user is deleted; a revoked key keeps its row and no longer works                              |
| Links: the long URLs and titles users enter, who created them and when                                   | Until the link is deleted                                                                               |
| Container logs, with usernames in audit events                                                           | Until Docker's rotation drops them: 3 files of 10 MB per service, which on a quiet site can mean months |
| `operator-audit.log`, the audit events of operator commands                                              | As long as you keep it                                                                                  |

**No address is stored.** The address of a visitor is looked up in the bundled DB-IP country database, in memory, and then dropped; it is never written to the database or a log. Name this country lookup in your own privacy notice, for example: _"When you open a short link, we look up the country of your IP address in a database on our own server. We store the country, not the address, and nothing is sent to anyone else."_

**A referrer host can still identify someone.** The host is coarse, but a host such as `intranet.small-company.example` or a personal site can tell who clicked. Treat click events as personal data for as long as they are kept.

**Erasing a user.** Delete the user on the Users screen: their sessions and API keys go with them, and their links stay, without an owner. Their username remains in audit events of the container logs until rotation drops them; to drop them at once, recreate the container with `docker compose -f compose.yaml -f compose.caddy.yaml up -d --force-recreate shortforge`. Remove their lines from `operator-audit.log` yourself. Failed sign-ins are logged without a username.

**Backups** hold the same data and follow your own retention, so an erased user and expired click events remain in older backups until those are deleted. Keep backups no longer than `CLICK_RETENTION_DAYS`, or delete older ones.

**After an import from YOURLS**, the old YOURLS database still holds full addresses, user agents and referrers of every click. Delete it, and its backups, once the move is done.

## Moving from YOURLS

This is the whole move from a YOURLS installation to Shortforge, in seven steps. [Importing from YOURLS](#importing-from-yourls) describes the command itself and its arguments.

### 1. Before

- Upgrade YOURLS to 1.8 or later (1.9 and 1.10 are supported, on MySQL or MariaDB): the importer needs the `title` column and the case-sensitive keyword column of those versions, and stops with a message naming what is missing otherwise.
- Run Shortforge once (see [Quick start](#quick-start)) and create, through the setup or the Users screen, the user who will own every imported link. The import never creates users.
- Back up both databases: YOURLS as you usually do, and Shortforge as in [Backup and restore](#backup-and-restore). The Shortforge backup taken now is the way to undo the import: restoring it returns Shortforge to the state before.
- Import before you point the short domain to Shortforge and announce the switch: the import may run while Shortforge serves, but a user who creates the same long URL during a batch waits for it.

### 2. Reaching the YOURLS database

The importer runs in a one-off container of the Shortforge stack, so the YOURLS database must be reachable from that container. Two override files of the release make that possible; download them next to `compose.yaml`, in the same folder and the same way as the files of the quick start, and check them against the same `SHA256SUMS`:

```sh
v=1.0.0
base="https://github.com/kaandroids/shortforge/releases/download/v$v"
for f in SHA256SUMS compose.import.yaml compose.import-network.yaml; do
  curl --proto '=https' -fsSLO "$base/$f"
done
sha256sum -c --ignore-missing SHA256SUMS
```

`sha256sum` must print `OK` for both override files. Then pick the case that fits:

| Where the YOURLS database runs                             | Override                                                                                                                                                   | Host in the URL                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In Docker on this machine                                  | `compose.import-network.yaml`, with `YOURLS_NETWORK` set to the database's Docker network (find it with `docker network ls`, for example `yourls_default`) | The database's service or container name, such as `yourls-db`                                                                                                     |
| On this machine, outside Docker or with its port published | `compose.import.yaml`                                                                                                                                      | `host.docker.internal` (the Docker bridge address of this machine, usually `172.17.0.1`) and the port; MySQL must listen on that address, not only on `127.0.0.1` |
| On another machine, through an SSH tunnel                  | `compose.import.yaml`, with the tunnel bound to the Docker bridge: `ssh -N -L 172.17.0.1:3307:127.0.0.1:3306 yourls-host`                                  | `host.docker.internal:3307`                                                                                                                                       |
| On another machine, without a tunnel                       | none                                                                                                                                                       | Its domain name, with `?ssl=verify` (and `ssl-ca` for your own authority, see [Importing from YOURLS](#importing-from-yourls))                                    |

**A MySQL server on this machine.** Outside Docker, add the bridge address to the addresses it listens on, in the `[mysqld]` section of its configuration, for the import only, and restart it: `bind-address = 127.0.0.1,172.17.0.1` (several addresses need MySQL 8.0.13 or later, or MariaDB 10.11 or later). Never use `0.0.0.0`, which listens on every interface, public ones included. For MySQL in a container, prefer `compose.import-network.yaml` (first row). If you publish its port instead, publish it only on the bridge, `-p 172.17.0.1:3306:3306`, never `-p 3306:3306`: Docker opens published ports with its own firewall rules, which bypass `ufw` and `firewalld`.

**Firewall.** A server listening on the bridge, or a tunnel bound to it, is reachable from every container of this machine. For the import, accept its port (3306, or 3307 for the tunnel above) only from Docker's address range and drop it from anywhere else; match the range, not the interface `docker0`, because the import container runs on its Compose project's own bridge (`br-...`). Remove both rules (`-D` instead of `-I`) and unbind the server after the import:

```sh
sudo iptables -I INPUT 1 -p tcp --dport 3306 -s 172.16.0.0/12 -j ACCEPT
sudo iptables -I INPUT 2 -p tcp --dport 3306 -j DROP
```

**Encryption.** Without `ssl` in the URL the connection is not encrypted. That is safe only on the same machine, on a Docker network or through an SSH tunnel, so the importer refuses it, before connecting, when the host resolves to any address that is not loopback or private (`ssl=verify` is named in the message), and then lets the server send its public key (which MySQL 8 needs for `caching_sha2_password` without TLS) only when every address the host resolves to is a loopback or private address. A remote database needs `ssl=verify`. `ssl=required` encrypts without checking the certificate and is accepted only for a host whose every address is loopback or private.

**A reader that may only read.** Create a database user with `SELECT` on the two tables the importer reads and nothing else. In the YOURLS database's client, started as an administrator with `MYSQL_HISTFILE=/dev/null` so that the statements are not kept in its history, with a password you generate with `openssl rand -hex 32` and type at the prompt (and your own table prefix if it is not `yourls_`):

```sql
CREATE USER 'yourls_reader'@'172.%' IDENTIFIED BY 'the-generated-password';
GRANT SELECT ON yourls.yourls_url TO 'yourls_reader'@'172.%';
GRANT SELECT ON yourls.yourls_log TO 'yourls_reader'@'172.%';
```

`'172.%'` admits the Docker addresses the import comes from on this machine, on a Docker network or through the bridge (check yours with `docker network inspect`). Through an SSH tunnel the connection arrives from the YOURLS machine itself: use `'yourls_reader'@'127.0.0.1'`; without a tunnel, use this machine's public address. Drop the user (`DROP USER 'yourls_reader'@'172.%';`) once the move is done. The options table and the YOURLS users are never read.

### 3. Passing the connection

Type the reader's password without echo into your shell, export it and the URL, and pass both to the container by name with `-e`, so that no value is on a command line, in the process list or in the shell history; unset both after the run. The URL never holds the password: the importer refuses one. For a database on a Docker network of this machine:

```sh
umask 077
touch operator-audit.log
read -rs YOURLS_MYSQL_PASSWORD && export YOURLS_MYSQL_PASSWORD
export YOURLS_MYSQL_URL='mysql://yourls_reader@yourls-db/yourls'
YOURLS_NETWORK=yourls_default docker compose -f compose.yaml -f compose.import-network.yaml \
  run --rm -T -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner alice --dry-run \
  2> >(tee -a operator-audit.log >&2)
```

For a database on this machine or behind a tunnel, use `-f compose.yaml -f compose.import.yaml` without `YOURLS_NETWORK`, and `host.docker.internal` as the host:

```sh
export YOURLS_MYSQL_URL='mysql://yourls_reader@host.docker.internal:3307/yourls'
docker compose -f compose.yaml -f compose.import.yaml \
  run --rm -T -e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD shortforge import-yourls --owner alice --dry-run \
  2> >(tee -a operator-audit.log >&2)
```

Use the overrides only with `run --rm` as shown: never run `docker compose ... -f compose.import-network.yaml up`, which would recreate the Shortforge service on the YOURLS network and keep it there.

When the move is done:

```sh
unset YOURLS_MYSQL_PASSWORD YOURLS_MYSQL_URL
```

### 4. Dry run, then the real run

Run the command first with `--dry-run`, as above. The dry run runs every batch exactly as the real run and rolls it back, so it writes nothing, but it takes about as long. Its report shows the numbers the real run will give:

```text
YOURLS import report (dry run: nothing was written)
Links read                        1,204
Links imported                    1,187   (of which renamed: 3)
Links skipped                        17   url_scheme 2, keyword_reserved 1, url_duplicate 14
Clicks imported as events        48,210
Clicks folded into daily counts 121,930
Clicks only in link totals          205
Clicks of skipped links             340
Orphan clicks                        88
Totals raised above YOURLS       1 link
Duration                        00:03:12
```

- **Links skipped** lists the reasons. After the table, the report lists each skipped link by keyword with its reason, each renamed link as `old -> new`, and each link whose total was raised (at most 1,000 lines of each).
- **Keywords that cannot be used here** (`keyword_reserved`, such as `admin`; `keyword_invalid`, such as a keyword with a dot or a space; `keyword_taken` by a link already in Shortforge) are skipped by default. With `--on-conflict rename` they get a new random keyword instead, after every other link has kept its own, and the report lists them as `old -> new`. The random keywords of a dry run are not the ones the real run draws.
- **`url_duplicate`**: a link whose normalised long URL (path, query and fragment included) is already a link in Shortforge, or was imported a moment before under another keyword. If YOURLS held the same URL under several keywords and you want to keep them all, set `ALLOW_DUPLICATE_URLS=true` in `.env` before importing (the import container reads it from there); you can turn it off again afterwards, because existing duplicates stay and only new links are judged. YOURLS links whose URLs differ only by `#fragment` are different links here and are all imported.
- **`url_scheme`** links (`ftp:`, `mailto:` and other schemes than `http` and `https`) are not imported, on purpose. **`url_invalid`** and **`url_too_long`** (over 2,048 characters) are not imported either, and **`short_url_loop`** is a long URL on the Shortforge domain itself, which would send visitors in a circle.
- **Clicks** inside the retention period (`CLICK_RETENTION_DAYS`, 180 days by default) become click events with the same coarse fields as a live click; older clicks become daily counts only, cut into days in `SITE_TIMEZONE`. Clicks that YOURLS counted without a log row stay in the link's total only. Clicks of skipped links are not imported. **Orphan clicks** are log rows whose keyword matches no link exactly (deleted or renamed links, or another case); they are counted, not imported.
- **Totals.** Each imported link's total equals the YOURLS click counter; when the log holds more clicks than the counter, the total is raised to the number of logged clicks and the link is listed.

When the dry run looks right, back up Shortforge again if anything changed since step 1, and run the same command without `--dry-run`. A run that stops on an error or on Ctrl-C keeps the batches it committed: run the same command again and it continues, skipping what is there as `already_imported`. Each run appends one `import.completed` audit line, with its counts and how it ended, to `operator-audit.log`.

### 5. API calls

Scripts that called the YOURLS API need the Shortforge API instead: [the mapping from the YOURLS API](docs/yourls-api-mapping.md) lists each YOURLS call with its Shortforge equivalent and the differences.

### 6. Bundled YOURLS plugins

Shortforge has no plugin system ([ADR 0014](docs/adr/0014-no-plugin-system-or-custom-pages.md)); third-party plugins do not work, and data that plugins kept in the options table is not imported.

- **Allow Hyphens in Short URLs**: not needed; hyphens and underscores are always allowed in keywords.
- **Random ShortURLs**: built in; a link created without a keyword always gets a random keyword of lowercase letters and digits, `KEYWORD_LENGTH` characters long (6 by default, not 5).
- **Sample Admin Page**, **Sample Plugin**, **YOURLS Toolbar** and **Random Backgrounds**: no equivalent.

### 7. After

- Point the short domain to Shortforge. Imported keywords keep their YOURLS values, sequential ones too, so their short URLs keep working; new links get random keywords ([ADR 0018](docs/adr/0018-random-generated-keywords.md)).
- A renamed keyword breaks its old short URL: the report lists every `old -> new`.
- `/abc+` still shows the statistics of `abc`.
- Redirects answer `302`, not the `301` of YOURLS, so browsers do not keep them and changes take effect at once ([ADR 0007](docs/adr/0007-redirect-and-click-recording.md)).
- Clicks older than `CLICK_RETENTION_DAYS` exist as daily counts only.
- Not imported: users and passwords, API signatures, options and plugin data, the address of each link's creator, the visitor address, full user agent and full referrer of each click (only the coarse fields are kept), skipped links and their clicks, and orphan clicks.
- Delete the YOURLS database, the reader user and their backups once the switch is done: they still hold every visitor address (see [Privacy and GDPR](#privacy-and-gdpr)).

## Development

You need Node.js 22 (see `.nvmrc`), pnpm and Docker.

```sh
pnpm install
(umask 077 && cp .env.example .env) # fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, SHORTFORGE_DB_PASSWORD and the password in DATABASE_URL)
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # PostgreSQL on 127.0.0.1:5432
pnpm dev                          # reads .env; server on :3000, admin app on :5173/admin/
```

| Command          | What it does                                                  |
| ---------------- | ------------------------------------------------------------- |
| `pnpm lint`      | ESLint and Prettier check                                     |
| `pnpm format`    | Format the code with Prettier                                 |
| `pnpm typecheck` | `tsc --noEmit` for server and web                             |
| `pnpm test`      | Vitest; the integration test reads `DATABASE_URL` from `.env` |
| `pnpm build`     | Build the admin app and the server into `dist/`               |
| `pnpm start`     | Run the built server                                          |
| `pnpm e2e`       | Playwright against a running stack (see below)                |

To build and run the whole stack from source, and to run the browser tests against it (the same `.env`; Compose builds the container's `DATABASE_URL` from `SHORTFORGE_DB_USER`, `SHORTFORGE_DB_PASSWORD` and `POSTGRES_DB`):

```sh
docker compose -f compose.yaml -f compose.dev.yaml up -d --build --wait
pnpm e2e
docker compose -f compose.yaml -f compose.dev.yaml down -v
```

`pnpm e2e` needs a fresh database: run `down -v` first, as above. The setup spec creates the first user with the one-time setup token, which comes from `E2E_SETUP_TOKEN` or from the Compose logs (the Compose variables must be set for that). A database that already has a user skips the setup spec; set `E2E_ADMIN_USERNAME` and `E2E_ADMIN_PASSWORD` if its first user is not the default one in `e2e/admin.ts`.

Install the browser once with `pnpm exec playwright install chromium`.

## Documentation

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Architecture decisions](docs/adr/README.md)
- [Infrastructure](docs/architecture/infrastructure.md)
- [Mapping from the YOURLS API](docs/yourls-api-mapping.md)

## Licence

[MIT](LICENSE).
