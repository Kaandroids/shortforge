# Moving from the YOURLS API to the Shortforge API

Shortforge is an unofficial rewrite of YOURLS, and its API is not the YOURLS API. This page maps each YOURLS call to the Shortforge call that replaces it, so that a script written for YOURLS can be changed call by call.

All Shortforge calls go to `/api/v1`, send and receive JSON, and carry the key in the header `Authorization: Bearer sf_...`. Create a key on the Account screen after signing in. A key is shown once, when it is made.

| YOURLS call | Shortforge call | Differences |
|---|---|---|
| `yourls-api.php?action=shorturl&url=&keyword=&title=` | `POST /api/v1/links` with JSON `{url, keyword?, title?}` | 201 with the link, or 200 with the existing link when duplicates are off. No IP address in the answer. `source=plugin` has no equivalent. Anonymous calls are impossible. |
| `action=expand&shorturl=` | `GET /api/v1/links/expand?shortUrl=` or `?keyword=` | Answers the link object (`url` where YOURLS said `longurl`); 404 Problem when unknown. A full short URL must be on the `PUBLIC_URL` origin. |
| `action=url-stats&shorturl=` | `GET /api/v1/links/expand?keyword=` for the `id`, then `GET /api/v1/links/{id}/stats` | Two calls. The link object already holds `clickCount`, `title` and `createdAt`; the statistics add the series and breakdowns. No creator IP. |
| `action=stats&filter=top&limit=&start=` | `GET /api/v1/links?sort=clicks&order=desc&pageSize=&page=` | `bottom` is `order=asc`, `last` is `sort=createdAt&order=desc`. `rand` does not exist. `limit` becomes `pageSize` (at most 100, default 25), `start` is an offset, so use `page = start / pageSize + 1`, with `start` a multiple of `pageSize`. The totals are the `summary` of the list. |
| `action=db-stats` | `GET /api/v1/stats` | `totalLinks` and `totalClicks` plus the overall series and breakdowns. |
| `action=version` | `GET /healthz` | The `version` field. `db=1` has no equivalent. |
| `username` and `password`, `signature`, `timestamp` and `hash` | `Authorization: Bearer sf_...` | Create a key on the Account screen. Credentials in the URL are refused with a 400. |
| `format=xml`, `simple`, `jsonp`, `callback` | none | JSON only. |
| Plugin actions | none | No plugin system ([ADR 0014](adr/0014-no-plugin-system-or-custom-pages.md)). |

Errors are Problem Details (`application/problem+json`) with a `type`, a `status`, a `detail` and, for a refused field, a list of `errors`. The HTTP status alone tells whether a call worked; YOURLS answered 200 with a failure inside the body.

The full description of every call is the OpenAPI document at `/api/v1/openapi.json` of your own installation.
