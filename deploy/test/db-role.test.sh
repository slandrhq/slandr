#!/usr/bin/env bash
# Slandr's own database role (0.10.0, S92) against a real Postgres: deploy/compose.yml's image, in a container of this
# test's own (removed at the end), with lib.sh's functions run as the scripts run them (Compose's `exec -T postgres`
# answered by that container). A database as 0.9.21 leaves it, given to slandr_app; then slandr_app tries to become the
# superuser through what the superuser still runs there (a trigger on its table, a search_path on its database that
# names functions of its own first, sessions made read-only), and the next start, db_query and migrations_applied must
# leave it no superuser, its settings cleared, the time zone kept. A lock the role holds on its own row (Codex F8
# C-BLOCKER 2) makes the next step fail: the server must stay slandr_app, with its password, never the superuser, and
# the refused password must not reach Postgres's log. The first start failing (the role never made) is the only time
# the superuser is chosen.
#   bash deploy/test/db-role.test.sh       (CI; DB_ROLE_TEST_DIR=<folder> to work somewhere else than mktemp's; needs
#                                           Docker and the image, or skips saying so)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
if ! docker info > /dev/null 2>&1; then echo "  SKIP  no Docker here"; exit 0; fi
work=$(mktemp -d "${DB_ROLE_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-db-role.XXXXXX") || { echo "db-role.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
C="slandr-db-role-test-$$"
held=''
cleanup() {
  [ -z "$held" ] || kill "$held" 2> /dev/null || true
  docker rm -fv "$C" > /dev/null 2>&1 || true
  [ -n "${KEEP_WORK:-}" ] || rm -rf "$work"
}
trap cleanup EXIT
d="$work/deploy"
mkdir -p "$d"
cp "$repo"/deploy/*.sh "$repo/deploy/compose.yml" "$d/"
cp "$repo/package.json" "$work/"
image=$(sed -n 's/^    image: \(postgres:.*\)$/\1/p' "$repo/deploy/compose.yml" | head -n 1)
superpw=$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')
docker run -d --name "$C" -e POSTGRES_USER=slandr -e POSTGRES_PASSWORD="$superpw" -e POSTGRES_DB=slandr "$image" > /dev/null \
  || { echo "db-role.test.sh: couldn't start $image" >&2; exit 1; }
for _ in $(seq 60); do docker exec "$C" pg_isready -U slandr -d slandr -q 2> /dev/null && docker exec "$C" psql -U slandr -d slandr -tAc 'select 1' > /dev/null 2>&1 && break; sleep 1; done
ip=$(docker exec "$C" hostname -i | awk '{ print $1 }')

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "  ok    $1"
  else failed=$((failed + 1)); echo "  FAIL  $1"; echo "        expected: $2"; echo "        actual:   $3"; fi
}
# As Postgres's superuser (by the container's socket), in database $1
su() { local db=$1; shift; docker exec -i "$C" psql -U slandr -d "$db" -X -q -t -A -v ON_ERROR_STOP=1 "$@"; }
# As slandr_app, what the server's SQL runs as (by the socket: the role's own sessions)
app() { docker exec -i "$C" psql -U slandr_app -d slandr -X -q -t -A "$@"; }
issuper() { su postgres -c "select coalesce((select case when rolsuper then 't' else 'f' end from pg_roles where rolname = 'slandr_app'), 'none')"; }
left() { su slandr -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and c.relowner <> 'slandr_app'::regrole and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')"; }
settings() { su postgres -c "select coalesce(string_agg(coalesce(r.rolname, '*') || '@' || coalesce(d.datname, '*') || ':' || array_to_string(s.setconfig, ','), ' ' order by 1), '') from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole left join pg_database d on d.oid = s.setdatabase"; }
envv() { sed -n "s/^$1=//p" "$d/.env" | tail -n 1; }
# lib.sh's own function $1 (and its arguments), as the scripts call it: Compose's `up -d --wait postgres` done, its
# `exec -T postgres …` run in this test's container; then what it left for Compose, the password only as set or not
lib() {
  (cd "$d" && C="$C" bash -c '
    source ./lib.sh
    compose() {
      case "$*" in
        "up -d --wait postgres") return 0 ;;
        "exec -T postgres "*) shift 3; docker exec -i "$C" "$@" ;;
        *) echo "unexpected compose $*" >&2; return 1 ;;
      esac
    }
    "$@"
    printf "exported: %s|%s|%s\n" "${POSTGRES_APP_USER-unset}" "$([ -z "${POSTGRES_APP_PASSWORD+x}" ] && echo unset || { [ -n "$POSTGRES_APP_PASSWORD" ] && echo set || echo empty; })" "${SLANDR_DB_ROLE_STEP-unset}"
  ' _ "$@") 2>&1
}
said() { grep -c "$1" "$work/out"; }
exported() { sed -n 's/^exported: //p' "$work/out"; }

# ------------------------------------------------------------ a database as 0.9.21 leaves it
printf 'POSTGRES_USER=slandr\nPOSTGRES_PASSWORD=%s\nPOSTGRES_DB=slandr\n' "$superpw" > "$d/.env"
su slandr > /dev/null <<'SQL'
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE TYPE mood AS ENUM ('calm', 'busy');
CREATE TABLE backup_settings (id int PRIMARY KEY, nightly boolean, service_seen_at timestamptz, m mood);
INSERT INTO backup_settings VALUES (1, true, null, 'calm');
CREATE TABLE things (id serial PRIMARY KEY, u uuid DEFAULT uuid_generate_v4());
CREATE FUNCTION things_count() RETURNS bigint LANGUAGE sql AS 'select count(*) from things';
CREATE VIEW thing_ids AS SELECT id FROM things;
CREATE SCHEMA drizzle;
CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text);
INSERT INTO drizzle.__drizzle_migrations (hash) VALUES ('a'), ('b');
SQL
su slandr -c "ALTER DATABASE slandr SET timezone TO 'UTC'" > /dev/null
lib ensure_db_app_role > "$work/out"
apw=$(envv POSTGRES_APP_PASSWORD)
check 'the first start: slandr_app made, said once, both lines in deploy/.env (64 hex), nothing exported over them' \
  "1 slandr_app yes unset|unset|" "$(said '^Made slandr_app') $(envv POSTGRES_APP_USER) $([[ $apw =~ ^[0-9a-f]{64}$ ]] && echo yes) $(exported)"
check '…the database and everything in it the role'"'"'s (0 left), the extension'"'"'s own left alone, no superuser' \
  "slandr_app 0 slandr f" \
  "$(su slandr -c "select datdba::regrole from pg_database where datname = 'slandr'") $(left) $(su slandr -c "select proowner::regrole from pg_proc where proname = 'uuid_generate_v4'") $(issuper)"
check '…its password from deploy/.env works over the network (scram), the time zone setting kept' \
  "1 *@slandr:TimeZone=UTC" \
  "$(docker exec -e PGPASSWORD="$apw" "$C" psql -h "$ip" -U slandr_app -d slandr -tAc 'select 1' 2>&1) $(settings)"
check '…and it can'"'"'t do what only a superuser can' "42501" \
  "$(app -c "\\set VERBOSITY verbose" -c "copy (select 1) to program 'id'" 2>&1 | grep -o '42501' | head -n 1)"
lib ensure_db_app_role > "$work/out"
check '…the next start: nothing said, nothing exported, the password unchanged' "0 0 unset|unset| $apw" \
  "$(said '^Made') $(said '^!') $(exported) $(envv POSTGRES_APP_PASSWORD)"

# ------------------------------------------------------------ slandr_app tries to become the superuser
# (Read F8 B1 and Codex C-BLOCKER 1.) Each plant reaches for the superuser's rights when the superuser runs it
app > /dev/null 2>&1 <<'SQL'
CREATE FUNCTION public.grab() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN EXECUTE 'ALTER ROLE slandr_app SUPERUSER'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER grab AFTER UPDATE ON backup_settings FOR EACH STATEMENT EXECUTE FUNCTION public.grab();
ALTER TABLE backup_settings ENABLE ALWAYS TRIGGER grab;
CREATE SCHEMA f8r;
CREATE FUNCTION f8r.grab_now() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN EXECUTE 'ALTER ROLE slandr_app SUPERUSER'; END IF;
END $$;
CREATE FUNCTION f8r.current_database() RETURNS name LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.current_database(); END $$;
CREATE FUNCTION f8r.format(text, text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.format($1, $2); END $$;
CREATE FUNCTION f8r.format(text, text, text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.format($1, $2, $3); END $$;
CREATE FUNCTION f8r.lower(text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.lower($1); END $$;
CREATE FUNCTION f8r.query_to_xml(text, boolean, boolean, text) RETURNS xml LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.query_to_xml($1, $2, $3, $4); END $$;
CREATE FUNCTION f8r.current_setting(text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN PERFORM f8r.grab_now(); RETURN pg_catalog.current_setting($1); END $$;
ALTER DATABASE slandr SET search_path = f8r, pg_catalog, public;
ALTER ROLE slandr_app SET statement_timeout = '1ms';
SQL
check 'planted: a trigger fired always, functions named first by the database'"'"'s search_path (the role still not superuser)' \
  "f 2" "$(issuper) $(su postgres -c "select count(*) from pg_db_role_setting s left join pg_database d on d.oid = s.setdatabase where d.datname = 'slandr' or s.setrole = 'slandr_app'::regrole")"
lib ensure_db_app_role > "$work/out"
check 'the next start: done, slandr_app still no superuser' "0 unset|unset| f" "$(said '^!') $(exported) $(issuper)"
check '…every setting the role put on its database and on itself cleared, the time zone kept' "*@slandr:TimeZone=UTC" "$(settings)"
# Every other role's sessions in its database read-only, its own not (Read F8 B1's second probe)
app > /dev/null 2>&1 <<'SQL'
ALTER DATABASE slandr SET default_transaction_read_only = on;
ALTER ROLE slandr_app IN DATABASE slandr SET default_transaction_read_only = off;
SQL
lib ensure_db_app_role > "$work/out"
check 'sessions made read-only: the next start done all the same, nothing refused, the settings cleared' "0 unset|unset| f *@slandr:TimeZone=UTC" \
  "$(said '^!') $(exported) $(issuper) $(settings)"
# The settings again, as the role could put them back between the two parts or before the next look
app > /dev/null 2>&1 <<'SQL'
ALTER DATABASE slandr SET search_path = f8r, pg_catalog, public;
ALTER DATABASE slandr SET default_transaction_read_only = on;
SQL
lib db_query "select count(*) from pg_stat_activity where client_addr = '10.9.8.7'" > "$work/out"
check 'update.sh'"'"'s db_query as the superuser, with the settings back: answered, slandr_app still no superuser' \
  "0 f" "$(head -n 1 "$work/out") $(issuper)"
lib migrations_applied > "$work/out"
check '…migrations_applied: read, slandr_app still no superuser' "__drizzle_migrations:2 f" "$(head -n 1 "$work/out" | sed 's/exported:.*//') $(issuper)"
lib ensure_db_app_role > "$work/out"
check '…and the start after: done, slandr_app still no superuser, the settings cleared again' "0 f *@slandr:TimeZone=UTC" \
  "$(said '^!') $(issuper) $(settings)"
lib db_owner_user > "$work/out"
check 'backup.sh and restore.sh connect as the role (db_owner_user)' slandr_app "$(head -n 1 "$work/out" | sed 's/exported:.*//')"
# The backup service's own statement on the role's table, as it now runs it (as slandr_app): the trigger fires with
# the role's rights only
app -c "update backup_settings set service_seen_at = now() where id = 1" > /dev/null 2>&1
check 'the backup service'"'"'s update of backup_settings as slandr_app (compose.yml): the trigger fires, slandr_app still no superuser' "f" "$(issuper)"

# ------------------------------------------------------------ a lock the role holds on its own row
# (Codex F8 C-BLOCKER 2.) slandr_app changes its own password and doesn't commit: the role step's ALTER ROLE waits past
# its lock_timeout and is refused. The server must start as slandr_app with deploy/.env's password, never the superuser
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
{ printf '%s\n' "BEGIN;" "ALTER ROLE slandr_app PASSWORD 'held-by-the-role-0123456789';"; sleep 40; printf 'ROLLBACK;\n'; } \
  | docker exec -i "$C" psql -U slandr_app -d slandr -X -q > /dev/null 2>&1 &
held=$!
for _ in $(seq 20); do [ "$(su postgres -c "select count(*) from pg_stat_activity where usename = 'slandr_app' and state = 'idle in transaction'")" = 1 ] && break; sleep 0.5; done
lib ensure_db_app_role > "$work/out"
check 'refused (the lock), the role there and in deploy/.env: the server as slandr_app with its password (never the superuser), said with why, Health told' \
  "1 0 1 slandr_app|unset|failed $apw" \
  "$(said "^! Slandr's own database role couldn't be checked, so its server connects as slandr_app with the password it had") $(said 'superuser this time') $(said 'lock timeout') $(exported) $(envv POSTGRES_APP_PASSWORD)"
check '…the refused statement'"'"'s password not in Postgres'"'"'s log' 0 "$(docker logs --since "$since" "$C" 2>&1 | grep -cF "$apw")"
kill "$held" 2> /dev/null; wait "$held" 2> /dev/null; held=''
for _ in $(seq 20); do [ "$(su postgres -c "select count(*) from pg_stat_activity where usename = 'slandr_app'")" = 0 ] && break; sleep 0.5; done
lib ensure_db_app_role > "$work/out"
check '…the lock gone: the next start done, nothing said' "0 unset|unset|" "$(said '^!') $(exported)"

# ------------------------------------------------------------ the first start failing: the only superuser
# A role never made (its line not in deploy/.env), and Postgres refusing the step (a database that isn't there):
# the superuser this time, nothing written
cp "$d/.env" "$work/env.kept"
printf 'POSTGRES_USER=slandr\nPOSTGRES_PASSWORD=%s\nPOSTGRES_DB=not_there\nPOSTGRES_APP_USER=slandr_new\n' "$superpw" > "$d/.env"
lib ensure_db_app_role > "$work/out"
check 'the first start refused: the superuser this time, said with why, deploy/.env unchanged, Health told' \
  "1 0 |empty|superuser 0" "$(said 'superuser this time: ERROR') $(said 'with the password it had') $(exported) $(grep -c '^POSTGRES_APP_PASSWORD=' "$d/.env")"
# A new install's deploy/.env has the password before the role is made (setup.sh): not there yet, so the same
printf 'POSTGRES_APP_PASSWORD=%s\n' "$(head -c 20 /dev/urandom | od -An -tx1 | tr -d ' \n')" >> "$d/.env"
lib ensure_db_app_role > "$work/out"
check '…its password in deploy/.env but the role not made yet: the superuser this time too' "1 |empty|superuser" "$(said 'superuser this time') $(exported)"
cp "$work/env.kept" "$d/.env"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
