#!/usr/bin/env bash
# Restores a backup made by backup.sh or the backup service (the same folders),
# replacing the database and the uploads. A backup brought back from its copy
# off the machine (restic restore) has its uploads as an uploads/ folder beside
# database.dump instead of uploads.tar.gz: docs/admins/backups.md.
#   deploy/restore.sh <backup folder>
# On a new machine: copy the backup folder over, put its env file at
# deploy/.env (same secrets), set the new machine's HTTPS choice in it, then
# run this. A backup from an older version is migrated when the server starts.
backup=${1:-}
[ -n "$backup" ] && [ -d "$backup" ] || { echo "Usage: deploy/restore.sh <backup folder>" >&2; exit 1; }
backup=$(cd "$backup" && pwd)
source "$(dirname "$0")/lib.sh"

require_docker
# Docker's version (1.0.0, lib.sh): one older than Slandr's floor ends it before anything is written or replaced
why=$(docker_version_refusal)
[ -z "$why" ] || die "Nothing changed: $why"
require_env
[ -f "$backup/database.dump" ] || die "$backup has no database.dump"
# The server's memory limit (0.10.2, lib.sh): asked now, not by the start at the end, once everything was replaced
why=$(server_memory_refusal)
[ -z "$why" ] || die "Nothing changed: $why"
db_user=$(env_get POSTGRES_USER slandr)
db_name=$(env_get POSTGRES_DB slandr)

say "Restoring $(cat "$backup/VERSION" 2>/dev/null || basename "$backup")"
if [ -f "$backup/env" ]; then
  secret_now=$(env_get BETTER_AUTH_SECRET)
  secret_then=$(grep -E '^BETTER_AUTH_SECRET=' "$backup/env" | tail -n 1 | cut -d= -f2-)
  if [ "$secret_now" != "$secret_then" ]; then
    say "Note: BETTER_AUTH_SECRET differs from the backup's. Everyone will be signed out, and what the backup keeps"
    say "under its secret can't be read under this one: everyone with two-step sign-in is locked out until an Admin"
    say "turns it off for them, and the mail password and sign-in providers' secrets must be entered again."
    say "To avoid that, copy BETTER_AUTH_SECRET from $backup/env into deploy/.env first, or add the backup's to"
    say "BETTER_AUTH_PREVIOUS_SECRETS in deploy/.env (comma-separated): the server then reads what's under it, and"
    say "writes it again under the current secret as it starts (deploy/slandr rotate-secret --finish once that's done);"
    say "the nightly schedule then needs saving again in Control panel → Backups."
  fi
fi
say "This replaces everything on this instance (messages, accounts, uploads) with the backup."
read -r -p "Type restore to go on: " answer
[ "$answer" = restore ] || die "Nothing changed."

# The backup service too (0.9.18): nothing backs up a database while it's replaced
compose stop server web backup
# Postgres and Redis's network as this version has it (1.0.0, lib.sh's recreate_network): made again first when it
# differs, so Compose doesn't meet one that does
recreate_network
compose up -d --wait postgres redis

# As Slandr's own database role (0.10.0, lib.sh, ensure_db_app_role), made or brought back first: what the backup holds
# (its tables' checks, indexes and functions) runs with the role's rights, never the superuser's. When the role can't
# be set up, nothing is replaced.
ensure_db_app_role
[ -z "$SLANDR_DB_ROLE_STEP" ] || die "Nothing was restored: Slandr's own database role couldn't be set up (said above), and the backup is only restored as it. Run deploy/restore.sh again once that's fixed."
db_owner=$(db_owner_user)
[ "$db_owner" != "$db_user" ] || die "Nothing was restored: Slandr's own database role isn't there."
say "Restoring the database…"
compose exec -T postgres dropdb -U "$db_user" --force --if-exists "$db_name"
compose exec -T postgres createdb -U "$db_user" -O "$db_owner" "$db_name"
# Through pipes: Docker installed as a snap can't read files it's handed. Owning nothing it had (--no-owner): all the
# role's, a backup from before 0.10.0 included.
cat "$backup/database.dump" | compose exec -T postgres pg_restore -U "$db_owner" -d "$db_name" --no-owner --exit-on-error
# The backup service's mark of the newest backup schedule it went by (0.10.0, in its /state): the restored row is older
# than that, so it's taken as it is again, as on a new instance. If this fails, the service counts the restored row as
# an old one put back, keeps at least 3 and the Creators are emailed, until the schedule is saved in Instance admin.
compose run --rm --no-deps -T --entrypoint rm backup -f /state/schedule.json > /dev/null 2>&1 || true
# …and the server's, in Redis (when the schedule was last saved, said to the backup service): the restored row's is older
compose exec -T redis redis-cli DEL backup:schedule-saved-at > /dev/null 2>&1 || true

if [ -f "$backup/uploads.tar.gz" ]; then
  say "Restoring the uploads…"
  cat "$backup/uploads.tar.gz" | compose run --rm --no-deps -T server sh -c 'find /data/uploads -mindepth 1 -delete && tar -xzf - -C /data/uploads'
elif [ -d "$backup/uploads" ]; then
  # From the copy off the machine: the uploads as files, packed here on the way in
  say "Restoring the uploads…"
  tar -C "$backup/uploads" -cf - . | compose run --rm --no-deps -T server sh -c 'find /data/uploads -mindepth 1 -delete && tar -xf - -C /data/uploads'
fi

start_slandr
say "Restored. Slandr $SLANDR_TAG is running."
