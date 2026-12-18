#!/usr/bin/env bash
# What the DigitalOcean image is made from (0.9.18), prepared on your own machine before `packer build`:
#   deploy/templates/digitalocean/prepare.sh                 the commit checked out (HEAD)
#   deploy/templates/digitalocean/prepare.sh --ref v1.0.0    a release
#   deploy/templates/digitalocean/prepare.sh --worktree      the tracked files as they are on disk, changes included
#                                                            (trying a change); --with-new adds files not yet added
#                                                            to git (never ignored ones: node_modules, .env)
# Into deploy/templates/digitalocean/out/ (or --out DIR):
#   slandr-source.tar.gz   the repository's files at that commit, without what a checkout's .private-paths lists
#                          (its own folders and files, which aren't Slandr's; the public repository has no such
#                          list), unpacked as /opt/slandr on the image. No .git: nothing that could hold a
#                          credential, and no history.
#   slandr-images.tar.gz   Slandr's images built from it (server, web, backup, caddy), as `docker save` writes them,
#                          tagged as deploy/compose.yml names them for that version; the image loads them, and
#                          SLANDR_BUILD=never on it runs them as they are.
#   manifest.txt           the version, the commit, each image's id, and both files' SHA-256 (the Packer build
#                          checks the files against it after uploading them).
# Why images saved here rather than pulled: a commit of your own has none published, and an image must never carry a
# registry sign-in. Why built here rather than on the build droplet: the image is built on DigitalOcean's smallest disk so any
# size can use it, too small a machine to build Slandr on, and no build tools or caches end up in it. For a release, the
# Packer template can pull the published images instead (slandr_images = "pull").
#
# Options: --ref REF, --worktree [--with-new], --out DIR, --no-build (save images already built under those names), --dockerfile F
# (another Dockerfile for the server, web and backup images: one without BuildKit's cache mounts where Docker has no
# BuildKit). The images are named as deploy/compose.yml names them by default (ghcr.io/slandrhq/slandr-…).
set -euo pipefail
export LC_ALL=C
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
ref=HEAD worktree='' with_new='' out="$here/out" build=1 dockerfile=''
while [ $# -gt 0 ]; do
  case $1 in
    --ref) ref=${2:?--ref needs a value}; shift 2 ;;
    --worktree) worktree=1; shift ;;
    --with-new) with_new=1; shift ;;
    --out) out=${2:?--out needs a folder}; shift 2 ;;
    --no-build) build=''; shift ;;
    --dockerfile) dockerfile=$(cd "$(dirname "${2:?--dockerfile needs a file}")" && pwd)/$(basename "$2"); shift 2 ;;
    -h|--help) sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (--help)" >&2; exit 1 ;;
  esac
done
registry=ghcr.io/slandrhq
command -v docker >/dev/null || { echo "Docker is needed to build and save the images." >&2; exit 1; }

# The files, as a tarball and unpacked for the build (in the output folder: never /tmp, which may be memory)
mkdir -p "$out"
src="$out/source"
rm -rf -- "$src"; mkdir -p "$src"
# The unpacked copy goes whatever happens, so a failed run leaves no stale source behind
trap 'rm -rf -- "$src"' EXIT
# Left out: what this checkout's .private-paths lists (one a line: a folder ending in /, or a file), and the list itself
private=(':!.private-paths')
if [ -f "$repo/.private-paths" ]; then
  while read -r p _; do
    if [ -n "$p" ] && [[ $p != '#'* ]]; then private+=(":!${p%/}"); fi
  done < "$repo/.private-paths"
fi
if [ -n "$worktree" ]; then
  commit="$(git -C "$repo" rev-parse --short HEAD)+changes"
  # Tracked files as they are on disk (and with --with-new, files not yet added, never ignored ones); each copied, never
  # linked
  listing=(-c)
  [ -z "$with_new" ] || listing=(-c -o --exclude-standard)
  git -C "$repo" ls-files -z "${listing[@]}" -- . "${private[@]}" \
    | (cd "$repo" && tar --no-recursion --ignore-failed-read --null -T - -cf -) | tar -xf - -C "$src"
else
  commit=$(git -C "$repo" rev-parse --short "$ref^{commit}")
  git -C "$repo" archive --format=tar "$ref" -- . "${private[@]}" | tar -xf - -C "$src"
fi
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$src/package.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Couldn't read the version from package.json." >&2; exit 1; }
[ ! -e "$src/deploy/.env" ] || { echo "deploy/.env is in the source: an image must never carry one." >&2; exit 1; }
tar -C "$src" --owner=0 --group=0 --numeric-owner -czf "$out/slandr-source.tar.gz" .
echo "Source: Slandr $version ($commit), $(du -h "$out/slandr-source.tar.gz" | cut -f1)"

images=()
# Slandr's LiveKit by its own tag (docker/livekit/TAG, 0.10.0), the rest by Slandr's version
lktag=$(sed -n 's/^tag=//p' "$src/docker/livekit/TAG")
[ -n "$lktag" ] || { echo "No tag in docker/livekit/TAG." >&2; exit 1; }
for svc in server web backup video caddy meter; do images+=("$registry/slandr-$svc:$version"); done
images+=("$registry/slandr-livekit:$lktag")
if [ -n "$build" ]; then
  for target in server web backup video meter; do
    echo "Building $target…"
    docker build -q ${dockerfile:+-f "$dockerfile"} --target "$target" -t "$registry/slandr-$target:$version" "$src" >/dev/null
  done
  echo "Building caddy…"
  docker build -q -t "$registry/slandr-caddy:$version" "$src/docker/caddy" >/dev/null
  echo "Building livekit…"
  docker build -q -t "$registry/slandr-livekit:$lktag" "$src/docker/livekit" >/dev/null
fi
for i in "${images[@]}"; do docker image inspect "$i" >/dev/null 2>&1 || { echo "No image $i here (built?)" >&2; exit 1; }; done
echo "Saving the images…"
docker save "${images[@]}" | gzip -6 > "$out/slandr-images.tar.gz"
rm -rf -- "$src"

{
  printf 'version=%s\ncommit=%s\n' "$version" "$commit"
  for i in "${images[@]}"; do printf 'image=%s %s\n' "$i" "$(docker image inspect -f '{{.Id}}' "$i")"; done
  (cd "$out" && sha256sum slandr-source.tar.gz slandr-images.tar.gz) | sed 's/^/sha256=/'
} > "$out/manifest.txt"
echo "Images: $(du -h "$out/slandr-images.tar.gz" | cut -f1). Ready in $out:"
cat "$out/manifest.txt"
