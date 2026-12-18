#!/usr/bin/env bash
# The sign-off check (.github/workflows/dco.yml, 1.0.0): every commit in <base>..<head> carries a Signed-off-by trailer
# whose email is its author's, case aside (CONTRIBUTING.md, "The sign-off", says why and how). A merge commit is
# skipped only when it adds no work of its own (two parents, and the tree git's own merge of them makes, as GitHub's
# Update branch button does, without a sign-off); every other merge is checked like any commit. Needs git 2.38 or
# later (merge-tree --write-tree). A co-author needs no line of their own. It runs git log, rev-list and rev-parse,
# and merge-tree --write-tree, which writes the tree objects of the merges it makes into the repository and changes
# nothing else; it prints every commit that fails.
#   scripts/check-signoff.sh <base> <head>
# Exit: 0 every commit signed off (or none to check); 1 one or more not, each named; 2 usage, or a base or head that
# isn't a commit in this repository.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 <base> <head>" >&2
  exit 2
fi
base=$1
head=$2
# Neither rev-list below fails the script on its own (each runs in a process substitution), so an unknown commit
# would read as nothing to check
for c in "$base" "$head"; do
  if ! git rev-parse -q --verify "$c^{commit}" >/dev/null; then
    echo "$0: $c is not a commit here" >&2
    exit 2
  fi
done

# A commit's own words go into the log: written so that none of them starts a line GitHub reads as a command, and an
# annotation's message escaped as GitHub asks (%, CR, LF)
clean() { local s=${1//::/: :}; s=${s//%/%25}; s=${s//$'\r'/%0D}; printf '%s' "${s//$'\n'/%0A}"; }
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

checked=0
missing=0
merges=0
# A merge is skipped only when it adds nothing of its own: two parents, and its tree is the one git's own merge of
# them makes with no conflict. Anything else (an octopus, a resolved conflict, a change amended in) is checked.
plain_merges=()
while IFS= read -r m; do
  [ -n "$m" ] || continue
  read -r -a parents <<<"$(git log -1 --format='%P' "$m")"
  if [ "${#parents[@]}" -eq 2 ] && auto=$(git merge-tree --write-tree "${parents[0]}" "${parents[1]}" 2>/dev/null) \
    && [ "$(printf '%s' "$auto" | head -1)" = "$(git rev-parse "$m^{tree}")" ]; then
    merges=$((merges + 1))
  else
    plain_merges+=("$m")
  fi
done < <(git rev-list --merges "$head" "^$base")
while IFS= read -r sha; do
  [ -n "$sha" ] || continue
  checked=$((checked + 1))
  author=$(git log -1 --format='%ae' "$sha")
  signed=no
  while IFS= read -r value; do
    [[ $value == *'<'*'>'* ]] || continue
    email=${value##*<}
    email=${email%%>*}
    if [ "$(lower "$email")" = "$(lower "$author")" ]; then signed=yes; fi
  done < <(git log -1 --format='%(trailers:key=Signed-off-by,valueonly,unfold)' "$sha")
  if [ "$signed" = no ]; then
    missing=$((missing + 1))
    short=$(git rev-parse --short=12 "$sha")
    echo "::error title=No sign-off::$short ($(clean "$(git log -1 --format='%s' "$sha")")) has no Signed-off-by line with its author's address, <$(clean "$author")>"
  fi
done < <(git rev-list --no-merges --reverse "$head" "^$base"; [ "${#plain_merges[@]}" -eq 0 ] || printf '%s\n' "${plain_merges[@]}")

if [ "$checked" -eq 0 ]; then
  echo "No commits to check ($merges merge commits skipped)."
  exit 0
fi
if [ "$missing" -gt 0 ]; then
  echo "$missing of $checked commits not signed off ($merges merge commits skipped)."
  echo "Each needs a line 'Signed-off-by: Your Name <the commit's author email>': git commit --amend -s signs off the last"
  echo "commit, git rebase --signoff <base branch> every commit of the branch, if they're all yours. CONTRIBUTING.md, \"The sign-off\"."
  exit 1
fi
echo "All $checked commits signed off ($merges merge commits skipped)."
