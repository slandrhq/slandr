#!/usr/bin/env bash
# The desktop packages on the release (1.0.0, release.yml's desktop-release job): the four that slandr.dev's signed
# update files name on the tag's GitHub release (upload.mjs --feed), from the run's own desktop-* artifacts:
#   slandr-<v>-setup.exe, slandr-<v>-setup.exe.blockmap, slandr-<v>-x86_64.AppImage, slandr-<v>-linux-amd64.deb
# The release is the run's own repository's (it makes the draft if there's none, as the other jobs do). For each:
#   - not on the release: uploaded;
#   - there with the same bytes (downloaded and hashed): left, said;
#   - there with other bytes (a run that built again): left, and the run ends with a notice, not a failure: the
#     release keeps the packages the signed feed names, and this run's are its artifacts only. Then nothing is uploaded,
#     so a release never holds two runs' packages; if any of the four is also missing, the run fails and says what to do.
# Never --clobber. Never the electron-builder update files (latest*.yml, which only upload.mjs signs), a .sig or the
# staged lockfile. It needs gh (GH_TOKEN with contents: write), sha512sum and coreutils; nothing is installed.
#   apps/desktop/scripts/attach-release.sh <tag> <owner/repo> <folder of the run's desktop artifacts>
# Exit: 0 attached, or already there (same bytes, or the notice); 1 a package missing or doubled in the run's
# artifacts, a release that can't be made or read, an upload that failed, or a release that needs a person; 2 usage.
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <tag> <owner/repo> <folder of the run's desktop artifacts>" >&2
  exit 2
fi
tag=$1 repo=$2 from=$3
# The tag and the repository come from the workflow (a dispatched tag is typed by a person): checked before any use
if ! [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "::error::$tag isn't a release tag (v<n>.<n>.<n>)"; exit 2; fi
if ! [[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then echo "::error::$repo isn't a repository (owner/name)"; exit 2; fi
[ -d "$from" ] || { echo "::error::$from isn't a folder"; exit 2; }
version=${tag#v}
names=("slandr-$version-setup.exe" "slandr-$version-setup.exe.blockmap" "slandr-$version-x86_64.AppImage" "slandr-$version-linux-amd64.deb")

fail() { echo "::error::$1"; exit 1; }

# 1. The run's four, each once and a plain file, before the release is touched. The exe and the AppImage are each the
# package their leg's update file names (its path: line), so a renamed build is found here and not by the feed.
declare -A file=()
for n in "${names[@]}"; do
  found=()
  while IFS= read -r -d '' f; do found+=("$f"); done < <(find "$from" -name "$n" -print0)
  [ "${#found[@]}" -eq 1 ] || fail "The run's desktop artifacts hold ${#found[@]} files named $n, not one: nothing was attached"
  f=${found[0]}
  if [ -L "$f" ] || [ ! -f "$f" ] || [ ! -s "$f" ]; then fail "$n in the run's desktop artifacts isn't a plain file with bytes in it: nothing was attached"; fi
  file[$n]=$f
done
for pair in "slandr-$version-setup.exe latest.yml" "slandr-$version-x86_64.AppImage latest-linux.yml"; do
  n=${pair% *} updates="$(dirname "${file[${pair% *}]}")/${pair#* }"
  grep -qxF "path: $n" "$updates" 2> /dev/null || fail "$n isn't the package ${pair#* } beside it names: nothing was attached"
done
[ "$(dirname "${file[slandr-$version-setup.exe.blockmap]}")" = "$(dirname "${file[slandr-$version-setup.exe]}")" ] ||
  fail "slandr-$version-setup.exe.blockmap isn't beside slandr-$version-setup.exe in the run's artifacts: nothing was attached"
declare -A size=() sum=()
for n in "${names[@]}"; do
  size[$n]=$(stat -c %s "${file[$n]}")
  sum[$n]=$(sha512sum < "${file[$n]}" | cut -d' ' -f1)
done

# 2. The release: made as a draft if there's none (the same line as the digests and source jobs)
gh release view "$tag" --repo "$repo" > /dev/null 2>&1 ||
  gh release create "$tag" --repo "$repo" --draft --verify-tag --title "$tag" --notes "Slandr $tag" ||
  gh release view "$tag" --repo "$repo" > /dev/null || fail "There's no release $tag on $repo, and it couldn't be made"

# Its assets, one line each: name, state, size
listing() {
  gh release view "$tag" --repo "$repo" --json assets --jq '.assets[] | [.name, .state, (.size | tostring)] | join("\t")'
}
assets=$(listing) || fail "The release $tag on $repo couldn't be read"

tmp=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/attach-release.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

# 3. Each of the four: absent, the same bytes, other bytes, or not finished uploading
absent=() same=() other=() unfinished=()
for n in "${names[@]}"; do
  line=$(printf '%s\n' "$assets" | awk -F'\t' -v n="$n" '$1 == n' | head -n 2)
  if [ -z "$line" ]; then absent+=("$n"); continue; fi
  [ "$(printf '%s\n' "$line" | wc -l)" -eq 1 ] || fail "The release $tag on $repo lists $n twice"
  IFS=$'\t' read -r _ state got <<< "$line"
  if [ "$state" != uploaded ]; then unfinished+=("$n ($state)"); continue; fi
  if [ "$got" != "${size[$n]}" ]; then other+=("$n"); echo "$n: on the release with $got bytes, this run's has ${size[$n]}"; continue; fi
  mkdir "$tmp/$n.d"
  gh release download "$tag" --repo "$repo" --pattern "$n" --dir "$tmp/$n.d" || fail "$n on the release $tag couldn't be downloaded to compare"
  [ -f "$tmp/$n.d/$n" ] || fail "$n on the release $tag came down as something else"
  if [ "$(sha512sum < "$tmp/$n.d/$n" | cut -d' ' -f1)" = "${sum[$n]}" ]; then same+=("$n"); echo "$n: already on the release with this run's bytes"
  else other+=("$n"); echo "$n: on the release with other bytes than this run's (same size)"; fi
  rm -rf "${tmp:?}/$n.d"
done

if [ "${#unfinished[@]}" -gt 0 ]; then
  fail "The release $tag on $repo has ${unfinished[*]}: an upload that never finished. Nothing was attached; delete that asset on the release by hand (never this job) and run this job again"
fi
if [ "${#other[@]}" -gt 0 ]; then
  if [ "${#absent[@]}" -gt 0 ]; then
    fail "The release $tag on $repo has ${other[*]} with other bytes than this run's, and not ${absent[*]}. Nothing was attached, so the release never holds two runs' packages: rerun the desktop-release job of the run that attached the others, or delete the release's packages by hand and run this job again"
  fi
  echo "::notice title=The release keeps its desktop packages::The release $tag on $repo already has ${other[*]} with other bytes than this run's (a run that built again). The release keeps the packages it has, which the signed feed names; this run's packages are its artifacts only, and none were attached."
  exit 0
fi

# 4. The absent ones uploaded (never over an asset: without --clobber, gh refuses a name the release has)
for n in ${absent[@]+"${absent[@]}"}; do
  echo "$n: attaching (${size[$n]} bytes)"
  gh release upload "$tag" "${file[$n]}" --repo "$repo" || fail "$n couldn't be attached to the release $tag; run this job again (what's there with this run's bytes is kept)"
done

# 5. Read back: each of the four on the release, uploaded, with this run's size (the bytes of those already there were
# compared above; upload.mjs --feed compares all four again before it signs)
assets=$(listing) || fail "The release $tag on $repo couldn't be read back"
for n in "${names[@]}"; do
  line=$(printf '%s\n' "$assets" | awk -F'\t' -v n="$n" '$1 == n')
  [ "$line" = "$n"$'\t'uploaded$'\t'"${size[$n]}" ] || fail "$n isn't on the release $tag as attached (read back: ${line:-nothing})"
done
echo "The release $tag on $repo has the four desktop packages: ${#absent[@]} attached by this run, ${#same[@]} already there with its bytes."
