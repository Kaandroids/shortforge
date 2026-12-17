#!/bin/sh
# The application's own role: owner of POSTGRES_DB, no superuser, no other database.
# The PostgreSQL entrypoint runs this once, on an empty volume, after it has created the
# superuser and POSTGRES_DB. It may run or source this file, so it leaves the shell's other
# options alone (only errexit is set) and never calls exit on success.
set -e
case "$SHORTFORGE_DB_USER" in
  ''|"$POSTGRES_USER")
    echo 'SHORTFORGE_DB_USER must be set and differ from POSTGRES_USER' >&2
    false
    ;;
esac
# Only lower-case hexadecimal digits, at least 32 of them (it goes into a connection URL).
case "$SHORTFORGE_DB_PASSWORD" in
  ''|*[!0-9a-f]*) weak=yes ;;
  *) if [ "${#SHORTFORGE_DB_PASSWORD}" -lt 32 ]; then weak=yes; else weak=no; fi ;;
esac
if [ "$weak" = yes ]; then
  echo 'SHORTFORGE_DB_PASSWORD must be at least 32 hexadecimal characters (openssl rand -hex 32)' >&2
  false
fi
# The password reaches psql through the environment (\getenv), never through its arguments.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_user SHORTFORGE_DB_USER
\getenv app_password SHORTFORGE_DB_PASSWORD
\getenv db POSTGRES_DB
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER DATABASE :"db" OWNER TO :"app_user";
REVOKE CONNECT, TEMPORARY ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"db" TO :"app_user";
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL
