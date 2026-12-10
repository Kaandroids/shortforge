---
id: 0005
status: accepted
date: 2026-12-01
features: [accounts, links, api, operations]
supersedes: none
---
# Users live in the database; the browser uses server-side sessions; state changes never use GET

## Context

The admin area and the API require login, and statistics pages are public. In the system this product replaces:
- users and passwords sat in a PHP config file that the application rewrote to hash passwords;
- the login cookie was a keyed hash of the username, which a password change or logout did not revoke;
- one secret key derived cookies, form tokens and API signatures alike;
- links could be created by a plain GET request, so another site could trigger it;
- edit and delete tokens were tied to a table row position rather than to the link;
- there was no way to add a user or change a password in the interface, and no limit on login attempts.

The product must stay simple and run without extra services.

## Decision

- **Users** are rows in the database: an email-free username and an Argon2id password hash (`@node-rs/argon2`). All users have the same rights. They manage links, users and their own API keys. The first user is created by the first-run setup. There are no default credentials.
- **Sessions** are rows in a `sessions` table. The cookie holds a random 256-bit token and the table stores only its SHA-256 hash. The cookie is named `__Host-sf_session` when served over HTTPS (`sf_session` on plain HTTP for local development). It is `HttpOnly`, `SameSite=Lax`, has no `Domain` attribute, and lasts 30 days, sliding.
- **Revocation:** logout deletes the session. A password change deletes all of that user's other sessions. Deleting a user deletes their sessions and API keys.
- **State changes** happen only through `POST`, `PATCH` and `DELETE` JSON requests. A cookie-authenticated request must carry an `Origin` header that matches the configured public URL; otherwise it is refused with 403. No endpoint changes state on `GET`. The browser bookmarklet opens a pre-filled form and never creates a link by itself.
- **Login** gives the same error for an unknown user and a wrong password. It verifies a dummy hash for unknown users so that timing is similar. It is rate limited per client address and per username (see the rate-limit decision).
- **API access** uses per-user API keys, never passwords or signatures in URLs (see the API decision). A request authenticated by an API key cannot create or revoke API keys, change a password, or create, delete or reset users. Those actions need a signed-in session, so a leaked key cannot take over the instance.

## Alternatives considered

### Stateless signed cookies (JWT)

They cannot be revoked on logout or password change without a server-side list, which brings back the session table anyway.

### Users in environment variables or a config file

This brings back the config-rewrite problems and makes user management impossible in the interface.

### An external identity provider (OIDC)

This adds a service a self-hoster must run. It can be added later beside local accounts.

### Per-form CSRF tokens

`SameSite=Lax` plus an `Origin` check on JSON-only state changes covers the same attacks with less machinery.

## Consequences

- Every request that needs a login costs one indexed session lookup. That is negligible at the expected load.
- No roles exist. Any user can delete any link or user except themselves. A self-hoster who needs roles needs a later change.
- Password reset by email is out of scope: no mail server. A user resets another user's password in the interface, and the operator can reset any password from the command line.
