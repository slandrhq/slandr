#!/usr/bin/env bash
# backup.sh doing the work itself, without the backup service (0.9.19, part twelve): the uploads' tar leaves out what
# must never be in a backup, the videos waiting their turn (their originals, metadata and all, in .video/queue) and the
# work folder around them, archives waiting for an import (.imports) and half-written files, and keeps the rest. On a
# copy of deploy/ with a stand-in for docker on PATH (Compose's exec runs tar on a folder of its own), so nothing real
# is touched.
#   bash deploy/test/backup-fallback.test.sh    (CI; BACKUP_FALLBACK_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${BACKUP_FALLBACK_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-backup-fallback.XXXXXX") || { echo "backup-fallback.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap 'rm -rf "$work"' EXIT
pass=0 fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; pass=$((pass + 1)); else echo "FAIL  $1"; echo "      expected: $2"; echo "      got:      $3"; fail=$((fail + 1)); fi; }

mkdir -p "$work/deploy" "$work/bin" "$work/uploads"
cp "$repo"/deploy/*.sh "$work/deploy/"
printf 'PUBLIC_URL=https://slandr.example\nSTORAGE_DRIVER=disk\n' > "$work/deploy/.env"
# The uploads volume: a stored file, a video's original waiting its turn and one being worked on, an archive waiting for
# an import, a half-written file
u="$work/uploads"
mkdir -p "$u/attachments/c1/f1" "$u/.video/queue" "$u/.video/0123abcd" "$u/.imports"
echo stored > "$u/attachments/c1/f1/file"
echo 'original with its GPS' > "$u/.video/queue/1e0c7a2e-5b8d-4c1a-9f3e-2a7b6c5d4e3f"
echo 'original being worked on' > "$u/.video/0123abcd/in.mp4"
echo archive > "$u/.imports/a.zip"
echo half > "$u/attachments/c1/f1/file.tmp"
export UPLOADS="$u"
# docker: Compose v2 there and reachable, no backup service running; pg_dump prints a stand-in; the server's tar runs
# here, on the folder above in place of /data/uploads
cat > "$work/bin/docker" <<'SH'
#!/usr/bin/env bash
case "$*" in
  "compose version"|info) exit 0 ;;
  *"ps --status running --services"*) exit 0 ;;
  *"exec -T postgres pg_dump"*) echo 'database'; exit 0 ;;
  *"exec -T server tar"*)
    args=(); seen=; for a in "$@"; do if [ -n "$seen" ]; then [ "$a" = /data/uploads ] && a="$UPLOADS"; args+=("$a"); fi; [ "$a" = server ] && seen=1; done
    exec "${args[@]}" ;;
esac
echo "docker stand-in: unexpected: $*" >&2; exit 3
SH
chmod +x "$work/bin/docker"

out=$(cd "$work/deploy" && PATH="$work/bin:$PATH" bash ./backup.sh 2>&1); code=$?
check 'backup.sh without the backup service: exits 0' 0 "$code"
made=$(find "$work/deploy/backups" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T??????Z' | head -n 1)
check '…a backup folder with the uploads in it' 1 "$([ -n "$made" ] && [ -s "$made/uploads.tar.gz" ] && echo 1 || echo 0)"
list=$(tar -tzf "$made/uploads.tar.gz" 2>/dev/null | sort)
check '…the stored file is in it' 1 "$(grep -cx './attachments/c1/f1/file' <<<"$list")"
check '…no .video entry at all: the queue'"'"'s originals and the work folder are never backed up' 0 "$(grep -c '^\./\.video' <<<"$list")"
check '…nor archives waiting for an import, nor half-written files' '0 0' "$(grep -c '^\./\.imports' <<<"$list") $(grep -c '\.tmp$' <<<"$list")"
[ "$code" -ne 0 ] && echo "$out"

echo "---"
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
