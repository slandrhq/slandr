#!/bin/sh
# Every Go module a Go image of Slandr's is built from has its licence in the image (0.10.0, K11; read round 4, S1).
#   scripts/image-licenses.sh <image> <folder in the image> <list in that folder>
#   scripts/image-licenses.sh slandr-livekit:ci /usr/share/doc/livekit-server/modules modules.txt
#   scripts/image-licenses.sh slandr-meter:ci /usr/share/doc/slandr-meter licenses.txt
# Copies the folder out of the image (docker create and cp: neither image has a shell) and fails if it, or its list, is
# missing or empty, if Go's own licence (go/LICENSE) isn't there, or if any module the list names has no licence file,
# or only an empty one, in its own folder (lines beginning # are the list's header). Prints how many it found.
set -eu
image=${1:?usage: image-licenses.sh <image> <folder> <list>}
folder=${2:?usage: image-licenses.sh <image> <folder> <list>}
list=${3:?usage: image-licenses.sh <image> <folder> <list>}
work='' id=''
# Set before anything is made, so a failed docker create leaves no folder behind (read round 5)
trap '[ -z "$id" ] || docker rm -f "$id" >/dev/null 2>&1 || true; [ -z "$work" ] || rm -rf "$work"' EXIT
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/image-licenses.XXXXXX")
id=$(docker create "$image")
docker cp -q "$id:$folder" "$work/doc" 2>/dev/null || { echo "image-licenses: $image has no $folder" >&2; exit 1; }
[ -s "$work/doc/$list" ] || { echo "image-licenses: $image has no list of its modules ($folder/$list), or it's empty" >&2; exit 1; }
[ -s "$work/doc/go/LICENSE" ] || { echo "image-licenses: $image has no licence for Go itself ($folder/go/LICENSE), or it's empty" >&2; exit 1; }
n=0 missing=0
while read -r path version kind; do
  case "$path" in ''|'#'*) continue ;; esac
  n=$((n + 1))
  if [ -z "$(find "$work/doc/$path" -maxdepth 1 -type f \( -iname 'LICENSE*' -o -iname 'LICENCE*' -o -iname 'COPYING*' \) -size +0c 2>/dev/null)" ]; then
    echo "✗ $path $version ($kind): no licence in $folder/$path" >&2; missing=$((missing + 1))
  fi
done < "$work/doc/$list"
[ "$missing" -eq 0 ] || { echo "image-licenses: $missing of $n modules without their licence in $image" >&2; exit 1; }
echo "$image: Go's licence and $n modules, each with its licence in $folder"
