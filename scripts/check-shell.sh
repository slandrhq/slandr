#!/usr/bin/env bash
# Every shell script in the repository through ShellCheck (0.10.0): each tracked file that ends in .sh or starts with
# a sh, bash or dash #! line, at warning level (a checkout may list folders of its own that hold notes, not Slandr's
# scripts, in .private-paths, each marked "unchecked": those are left out; Slandr's repository has no such file),
# following what each one sources (-x) from beside it (-P SCRIPTDIR). Found, not listed by hand, so a new
# script is read the day it lands. CI runs it, and so can you:
#   scripts/check-shell.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
command -v shellcheck > /dev/null || { echo "check-shell.sh: shellcheck is needed (apt install shellcheck)" >&2; exit 1; }
# Its version first: GitHub's runner and a machine here may have different ones, which can count differently
shellcheck --version | sed -n 's/^version: /ShellCheck /p'

unchecked=()
if [ -f .private-paths ]; then
  while read -r p flag _; do
    if [ "$flag" = unchecked ] && [[ $p != '#'* ]]; then unchecked+=("$p"); fi
  done < .private-paths
fi

files=()
while IFS= read -r -d '' f; do
  for p in ${unchecked[@]+"${unchecked[@]}"}; do [[ $f == "$p"* ]] && continue 2; done
  [ -f "$f" ] || continue # (deleted here, not yet committed)
  first=
  if [[ $f == *.sh ]]; then files+=("$f"); continue; fi
  IFS= read -r first < "$f" 2> /dev/null || true
  [[ $first =~ ^#![[:space:]]*[^[:space:]]*/(env[[:space:]]+)?(ba|da)?sh([[:space:]]|$) ]] && files+=("$f")
done < <(git ls-files -z)

[ "${#files[@]}" -gt 0 ] || { echo "check-shell.sh: no shell scripts found (is this a git checkout?)" >&2; exit 1; }
if shellcheck -x -P SCRIPTDIR -S warning "${files[@]}"; then
  echo "${#files[@]} scripts read, no warnings."
else
  echo "${#files[@]} scripts read; the warnings above need fixing (or a disable line with its reason)." >&2
  exit 1
fi
