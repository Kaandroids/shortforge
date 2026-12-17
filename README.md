# Shortforge

Shortforge is a self-hostable URL shortener: one Node.js application and one PostgreSQL database, run with Docker Compose.

Shortforge is an unofficial rewrite of [YOURLS](https://yourls.org) in TypeScript. It is not affiliated with or endorsed by the YOURLS project. We credit YOURLS for the idea and the experience it gave its users; Shortforge shares no code or logo with it. See [ADR 0001](docs/adr/0001-independent-mit-licensed-rewrite.md).

## Status

Under construction. Only the foundation exists: configuration, migrations, logging, security headers, a health endpoint and an empty admin start page. There are no releases yet.

## Quick start with Compose

You need Docker with Compose. This runs the published image; nothing is built. The image appears with the first release (a `v*` tag); until then, build it from a clone instead:

```sh
(umask 077 && cp .env.example .env) # then fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, SHORTFORGE_DB_PASSWORD and the password in DATABASE_URL)
docker compose -f compose.yaml -f compose.dev.yaml up -d --build
```

With a release available:

```sh
(umask 077 && cp .env.example .env) # then fill in the empty values (PUBLIC_URL, POSTGRES_PASSWORD, SHORTFORGE_DB_PASSWORD and the password in DATABASE_URL)
docker compose pull
docker compose up -d
```

**First-run setup.** While no user exists, the application writes a one-time setup token to its log. Read it with:

```sh
docker compose logs shortforge | grep setup.token
```

The line is JSON with `"event":"setup.token"` and the token in its `token` field. Open <http://127.0.0.1:3000/admin>, which leads to the setup screen, enter the token, the site name and the first username and password, then sign in. The token works once. If you missed it, restart the container (`docker compose restart shortforge`): each start without a user makes a new token.

`SHORTFORGE_VERSION` in `.env` names the release to run and has no default: `docker compose pull` never moves an installation to a new release, and changing the version does (see [Security of the deployment](#security-of-the-deployment)). Generate both passwords with `openssl rand -hex 32`. The application listens on <http://127.0.0.1:3000>, on this machine only; PostgreSQL is not published. `/admin` is the admin app and `GET /healthz` reports the version, the database state and the client address as the application sees it.

To serve a domain with automatic TLS, set `SHORTFORGE_DOMAIN` in `.env`, point the domain at your machine and add the Caddy override. Only Caddy listens publicly, on ports 80 and 443:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d
```

Set `TRUST_PROXY` in `.env` to the address of your reverse proxy, or to `none` when nothing sits in front of the application (the Caddy override sets it). Left unset, the application believes `X-Forwarded-For` from every private address, the sign-in limits can be bypassed with forged headers, and startup logs a warning. See [Running behind a proxy](#running-behind-a-proxy).

Back up the database with `docker compose exec db pg_dump -U postgres shortforge > backup.sql` (use your `POSTGRES_USER` and `POSTGRES_DB`): backups and restores use the maintenance superuser, not the application's role.

## Security of the deployment

The Compose files run with least privilege ([ADR 0029](docs/adr/0029-least-privilege-compose-deployment.md)). They need Docker Engine 27 or later and Compose 2.24 or later.

- **Two database roles.** `POSTGRES_USER` (`postgres` in `.env.example`) is the maintenance superuser, for backups, restores and the first initialisation. The application connects as `SHORTFORGE_DB_USER`, its own role: owner of `POSTGRES_DB`, not a superuser, with no right to create roles or databases and no access to other databases. `initdb/10-shortforge-role.sh` creates it once, on an empty database volume. The script is mounted read-only, reads the password through the environment (never through a command line), and refuses a role named like the superuser and a password that is not at least 32 hexadecimal characters (`openssl rand -hex 32`). When it refuses, the database container stops and restarts but never becomes healthy (its healthcheck needs the application's role); read the reason with `docker compose logs db`, then remove the half-initialised volume with `docker compose down -v` and start again. A database volume made before this role existed has none: see _Upgrading from an earlier installation_ below.

**Upgrading from an earlier installation** (one that connected as `POSTGRES_USER`). The existing volume has no application role, so it is recreated:

1. Back up with the old superuser: `docker compose exec db pg_dump --no-owner -U <old POSTGRES_USER> <POSTGRES_DB> > backup.sql`.
2. `docker compose down -v` (this removes the database volume).
3. In `.env`, set `POSTGRES_USER=postgres`, add `SHORTFORGE_DB_USER` and `SHORTFORGE_DB_PASSWORD` (`openssl rand -hex 32`) and set `SHORTFORGE_VERSION`. Do not reuse the old `POSTGRES_USER` as `SHORTFORGE_DB_USER`: the script refuses equal names, and a role that already owns objects in a restored dump is not the clean application role.
4. `docker compose up -d db`, wait until it is healthy, restore with the new superuser (`docker compose exec -T db psql -U postgres -d <POSTGRES_DB> < backup.sql`), then give the tables to the application's role: `docker compose exec db psql -U postgres -d <POSTGRES_DB> -c "REASSIGN OWNED BY postgres TO <SHORTFORGE_DB_USER>"`.
5. `docker compose up -d`.

- **Only the variables each service needs.** The application receives its own settings, never the superuser password. The database receives only its own variables.
- **Hardened containers.** Every service runs with a read-only file system (and small, size-limited temporary file systems where it needs them), with all Linux capabilities dropped, `no-new-privileges` and a limit on processes. PostgreSQL gets back the five capabilities its entrypoint needs to prepare its directories and switch to its own user; Caddy gets back `NET_BIND_SERVICE`. Memory is limited to 512 MB for the application and the database and 128 MB for Caddy. A program that needs a writable path outside its volumes fails; report it.
- **A pinned version.** `SHORTFORGE_VERSION` is required. Add `@sha256:...` from the release notes (`1.0.0@sha256:...`) to pin the exact image. The image holds no npm, npx, yarn or corepack, and CI scans it for known vulnerabilities on every pull request.
- **Keep `.env` private.** Create it with `umask 077` and keep it at `chmod 600`; it holds passwords.

## Using Shortforge

Signed-in users create, edit and delete short links, and every user may edit and delete every link. Without a keyword, one is generated; `KEYWORD_LENGTH` sets its length. A long URL that already has a short link answers with that link, unless `ALLOW_DUPLICATE_URLS` is on. The words `admin`, `api`, `assets`, `healthz`, `livez`, `readyz`, `metrics`, `static`, `setup`, `robots.txt` and `favicon.ico`, and anything that starts with a dot, are never keywords. Each user, with sessions and API keys together, may create 60 links a minute.

Titles are fetched only from public addresses, on ports 80 and 443 ([ADR 0027](docs/adr/0027-title-fetch-address-policy-and-pinning.md)). Do not run Shortforge behind a NAT64 gateway that uses its own prefix, or block that prefix at the firewall: such addresses map private IPv4 addresses to IPv6 addresses that look public, and the check cannot recognise them.

### Bookmarklet and shortening by typing

The Tools page in the admin area has one bookmarklet. Drag its button to your bookmarks bar; on any page, select it to open the quick-shorten form in a new tab, filled with that page's address and title. The form creates a link only when you select Shorten, and the page you came from never sees it (the tab opens with `noopener`). The bookmarklet holds no password, key or session: it only carries the site address from `PUBLIC_URL` and, when run, the address and title of the current page. If you cannot drag it, copy the code from the page and paste it as the address of a new bookmark. Selecting the button on the Tools page itself does nothing.

You can also type the short domain in front of any address, for example `https://short.example/https://example.com/page`. That opens the same form with the address filled in, query string included, and it also creates nothing until you confirm. You must be signed in; otherwise you are sent to the sign-in page and back.

### API

Create an API key on the Account screen, then call the link endpoints under `/api/v1`. A key needs no `Origin` header; a browser session does.

```sh
curl -H "Authorization: Bearer $SHORTFORGE_KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}' https://short.example/api/v1/links
```

The answer is `201` with the new link, or `200` with the existing link when the URL already has one. Read, edit and delete a link by its id with `GET`, `PATCH` and `DELETE` on `/api/v1/links/{id}`; `GET /api/v1/links/expand?shortUrl=...` (or `?keyword=...`) finds a link from its short URL. The OpenAPI document is at `/api/v1/openapi.json`. If you call YOURLS today, [the mapping from the YOURLS API](docs/yourls-api-mapping.md) names the Shortforge call for each of its calls.

### Short links and statistics

A visitor who opens `https://short.example/abc` is sent on with a `302` redirect to the long URL. The answer is never cached (`Cache-Control: private, no-store`), carries `X-Robots-Tag: noindex` and has no body, so editing or deleting a link takes effect at once. Keywords are case-sensitive: `Abc` and `abc` are two links. A trailing slash and a query string are ignored, and the query string is not passed on to the long URL. An unknown or malformed address gets a small 404 page, and while the database is unreachable a redirect answers `503`.

Every `GET` that redirects counts one click, recorded after the answer has been sent. `HEAD` requests are not counted. Crawlers and other bots are counted like anyone else, and nothing switches recording off. At most 10 clicks a minute are counted for one address on one link, so a single address cannot inflate a count quickly; the visitor is still redirected. Under a very heavy load (more than 1,000 clicks waiting to be written) further clicks are dropped and counted in one log line a minute (`click.dropped`); a click that fails to be written is logged as `click.failed` with its keyword and link id and not retried. The server waits up to 2 seconds for waiting clicks when it stops.

The address behind a click is the connection's address, or the one in `X-Forwarded-For` when the connection comes from a proxy listed in `TRUST_PROXY` (see [Running behind a proxy](#running-behind-a-proxy)). No header of a CDN is read.

Opening `https://short.example/abc+` shows the public statistics page of the link, with no sign-in. It is sent with `no-store` and `noindex`, counts no click, and answers the same 404 page as an unknown keyword when `PUBLIC_STATS` is `false` or the link does not exist. Typing `https://short.example/https://example.com/page?a=1` in front of a long URL opens the quick-shorten form of the admin app with that URL filled in (after sign-in); nothing is created by the request, and the address is never written to a log. No page of Shortforge may be shown in a frame (`frame-ancestors 'none'`).

### Abuse

A short link is an open redirect by nature: anyone with an account can create links that carry your domain's reputation, so give accounts only to people you trust. To find every link to a reported target, search the link list by URL. Delete a reported link and it stops redirecting at once; nothing is cached. Rate limits for the public paths need a module of your reverse proxy (for Caddy, a third-party module such as `caddy-ratelimit` and a custom build). For sizing: one redirect costs one indexed lookup of about a millisecond, so the reference machine serves hundreds of redirects a second, far above a few thousand a day.

The cap of 10 clicks a minute is per address, so someone with many addresses can still inflate a count; the counts are not proof of reach. At most 6 keyword lookups run at once; beyond that a visitor gets the `503` page at once. Every database statement of the application ends after 5 seconds, and a redirect waits at most 3 seconds for its lookup before it answers `503`.

### Checking the redirect time

`pnpm exec tsx scripts/latency.ts https://short.example some-keyword` sends 50 requests a second for 20 seconds, each from its own address, and fails when the 95th percentile of the answer time is 50 ms or more. Run it on the server's host or close to it: from far away it measures the network too, not only the server. The end-to-end suite runs the same measurement against the built image, and also checks the server's own timings and that every click was recorded.

### Short links can be guessed

A short link is not a secret. Random keywords make guessing harder but not impossible, more so when they are short: keep `KEYWORD_LENGTH` at 6 or more, and do not shorten links to documents that must stay private.

## Running behind a proxy

The application learns a visitor's address from the `X-Forwarded-For` header, but only when the connection comes from a proxy listed in `TRUST_PROXY`. The address is used for rate limits and is never stored or logged.

- **With the Caddy override** (`compose.caddy.yaml`), Caddy has the fixed addresses `10.213.0.2` and `fd5f:213::2` on its own `proxy` network, which has IPv6 so that a visitor keeps their own address, and the override sets `TRUST_PROXY=10.213.0.2,fd5f:213::2`. Caddy is the only proxy the application trusts. Host processes reach the application from the bridge gateway `10.213.0.1`, which is not trusted, so they cannot pretend to be someone else. If `10.213.0.0/29` or `fd5f:213::/64` collides with a network of yours, change the subnets, the addresses and `TRUST_PROXY` together. On a host with IPv6 turned off in the kernel, remove the IPv6 lines of the override and the IPv6 entry of `TRUST_PROXY`.
- **Logs.** Caddy's access log is off. The `Caddyfile` filters Caddy's own lines (errors, TLS): client addresses are masked to IPv4 /16 and IPv6 /32, and the query string and the request headers are removed, so the proxy keeps no raw address either. Do not turn on `debug` logging, which writes raw addresses into the message text. It also gives a client 30 seconds to send a request body and keeps idle connections to the application for 60 seconds.
- **With another proxy**, keep its idle timeout towards the application shorter than the application's keep-alive timeout of 75 seconds, or it will reuse connections the application has closed and answer 502 to some POST requests (nginx `keepalive_timeout` and the 60 s default of an AWS load balancer fit). Set `TRUST_PROXY` to that proxy's address or range, as narrow as you can. The default (`10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7`) trusts every private network, which suits a setup where only your proxy can reach the application and nothing else does. `none` trusts no proxy, and the wildcards `*` and `true` are refused.
- **Check it.** `GET /healthz` shows the address the application resolved for your request, and whether it came through a trusted proxy:

  ```sh
  curl -s https://links.example.com/healthz
  # {"status":"ok","version":"...","database":"ok","clientAddress":"203.0.113.7","viaTrustedProxy":true}
  ```

  `clientAddress` should be your own public address and `viaTrustedProxy` should be `true`. If you see the proxy's address instead, `TRUST_PROXY` does not include the proxy, and every visitor shares one rate limit counter. If `viaTrustedProxy` is `false` while a proxy is in front, the proxy is not sending `X-Forwarded-For` or is not trusted.

- **Do not trust more than you need.** A wide `TRUST_PROXY` lets anyone who can reach the application through a trusted range send a made-up `X-Forwarded-For` and choose the address that is counted: they can dodge the rate limits or use up someone else's. Never publish the application's own port on a public interface while a wide range is trusted; the Compose files publish it on `127.0.0.1` only.

## Operator commands

The image runs `shortforge` with a command. `serve` is the default; the others run once and stop. Run them in a one-off container of the Compose stack, with `-T` when you pipe input:

| Command                                           | What it does                                                                                                                                 | Exit codes                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `migrate`                                         | Applies the pending database migrations (the server does this at start too) and prints the name of each one on stdout, or `Nothing to apply` | 0 done, 1 failed                                                                    |
| `user:reset-password USERNAME [--password-stdin]` | Sets a new password, ends every session of the user and keeps their API keys                                                                 | 0 done, 1 failed (unknown user, password refused), 2 wrong arguments or no terminal |
| `import-yourls ARGS`                              | Imports links and clicks from a YOURLS database; everything after the name goes to the importer                                              | 0 done, 1 failed, 2 wrong arguments                                                 |
| `help`                                            | Prints the usage on stdout                                                                                                                   | 0                                                                                   |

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
docker compose run --rm -T shortforge user:reset-password alice --password-stdin \
  < new-password.txt 2> >(tee -a operator-audit.log >&2)
```

The password follows the rule of the sign-in screen (12 to 128 characters). An unknown user is refused before the password is read.

## The country database

Shortforge finds the country of a click with the free "IP to Country Lite" database of [DB-IP](https://db-ip.com), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The file is downloaded once, when the image is built, checked against a SHA-256 checksum and looked up in memory; the running application never contacts DB-IP or any other host. The About screen shows the release month and the attribution, and the third-party list includes the database.

The month, the URL, the checksum and a probe address with its expected country are pinned in `scripts/country-db.json`. The build fails when the checksum differs or when the probe address resolves to another country. A build without the file (for example `pnpm dev`) starts with a warning and records clicks without a country.

### Updating the country database

DB-IP publishes a new file each month at `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz`.

1. Download the new file and compute its checksum: `shasum -a 256 dbip-country-lite-YYYY-MM.mmdb.gz`.
2. Change `month`, `url` and `sha256` in `scripts/country-db.json`, and keep or change the probe (an address with a stable country, such as `8.8.8.8`, which is in the United States).
3. Run `docker build .` (or `pnpm exec tsx scripts/fetch-country-db.ts scripts/country-db.json /tmp/country.mmdb`) to check the pin, and open one pull request with the change.

DB-IP removes old monthly files after some time, so a build of an old pin can start to fail with a download error. CI downloads the file again on every image build that misses the Docker cache, so a vanished file shows up there first; the fix is a newer pin.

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
