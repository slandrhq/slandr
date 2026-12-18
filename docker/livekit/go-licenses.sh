#!/bin/sh
# The licences of the Go modules a Go program of Slandr's is built from (0.10.0, K11): the video meter (apps/meter) and
# LiveKit as Slandr's LiveKit image builds it. Here, in docker/livekit, because LiveKit's image builds from this folder
# alone and the meter's from the whole repository, so both reach it. Run in the Go image, from the module's folder, after
# its modules are downloaded:  sh go-licenses.sh <package> [<folder to copy each licence and notice into>]
# Prints each module with its version and licence, and fails on any module whose licence isn't one Slandr may ship in
# its images (permissive: MIT, BSD, ISC, Apache-2.0, or MPL-2.0 kept as a separate file) or that has no licence file.
# With a folder, each module's LICENSE and NOTICE (Apache-2.0's, where there is one) are copied there, for the image,
# and Go's own (go/LICENSE: every Go program links its standard library, BSD-3-Clause; read round 5). A module another
# replaces (LiveKit's forks of Pion's) is listed, and its licence kept, under the one really built in, at its version.
# The list starts with lines beginning # that say what it is and where each module's source is (MPL-2.0's §3.2 among
# what asks for that).
# Keeps no file of its own between runs (read round 4: a marker in /tmp outlived a killed run and failed the next).
set -eu
pkg=${1:?usage: go-licenses.sh <package> [<folder>]}
out=${2:-}
list=$(go list -deps -f '{{with .Module}}{{if not .Main}}{{with .Replace}}{{.Path}} {{or .Version "local"}} {{.Dir}}{{else}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}{{end}}' "$pkg" | sort -u)
[ -n "$list" ] || { echo "go-licenses: no modules found for $pkg" >&2; exit 1; }
bad=0
goroot=$(go env GOROOT)
[ -s "$goroot/LICENSE" ] || { echo "go-licenses: Go's own LICENSE isn't at $goroot/LICENSE" >&2; exit 1; }
echo "# The Go modules this program is built from: each one's path, version and licence. Each licence (and NOTICE) is"
echo "# in the folder of its path beside this list; Go's own ($(go env GOVERSION), its standard library, BSD-3-Clause) in go/."
echo "# Each module's source is its path at the version named: https://proxy.golang.org/<path>/@v/<version>.zip, or its"
echo "# own repository at that version (for the MPL-2.0 ones too, unchanged)."
if [ -n "$out" ]; then mkdir -p "$out/go"; cp "$goroot/LICENSE" "$out/go/LICENSE"; fi
# The loop reads a here-document, not a pipe, so it runs in this shell and what it counts is still here after it
while read -r path version dir; do
  file=$(find "$dir" -maxdepth 1 -type f \( -iname 'LICENSE*' -o -iname 'LICENCE*' -o -iname 'COPYING*' \) | sort | head -n 1)
  if [ -z "$file" ]; then echo "✗ $path $version: no licence file"; bad=$((bad + 1)); continue; fi
  if grep -q 'Apache License' "$file"; then kind=Apache-2.0
  elif grep -q 'Mozilla Public License' "$file"; then kind=MPL-2.0
  elif grep -q 'Permission is hereby granted, free of charge' "$file"; then kind=MIT
  elif grep -q 'Redistribution and use in source and binary forms' "$file"; then kind=BSD
  elif grep -qE 'ISC License|Permission to use, copy, modify, and/or distribute this software' "$file"; then kind=ISC
  else kind=unknown; fi
  if [ "$kind" = unknown ]; then echo "✗ $path $version: a licence not on the list ($(basename "$file"))"; bad=$((bad + 1)); continue; fi
  echo "$path $version $kind"
  if [ -n "$out" ]; then
    mkdir -p "$out/$path"
    cp "$file" "$out/$path/"
    for n in "$dir"/NOTICE*; do [ -f "$n" ] && cp "$n" "$out/$path/"; done
  fi
done <<LIST
$list
LIST
[ "$bad" -eq 0 ] || { echo "go-licenses: $bad module(s) without a licence Slandr may ship" >&2; exit 1; }
