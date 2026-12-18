#!/usr/bin/env bash
# Names a release's version in every one-click template (0.9.18), for the release checklist (CONTRIBUTING.md):
#   deploy/templates/set-version.sh            the version in package.json
#   deploy/templates/set-version.sh 0.9.19     that one
# The images' tags in compose.yml and each platform's docker-compose.yml, umbrel-app.yml's and CasaOS's version, and
# Dokploy's meta.json. deploy/test/templates.test.sh checks they all match package.json. Not Slandr's LiveKit's, which is
# tagged by its own version (docker/livekit/TAG, 0.10.0; scripts/check-pins.mjs holds every file to it).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
version=${1:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../../package.json")}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a version (three numbers): $version" >&2; exit 1; }
v='[0-9]\{1,\}\.[0-9]\{1,\}\.[0-9]\{1,\}'
for f in compose.yml coolify/docker-compose.yml dokploy/docker-compose.yml casaos/docker-compose.yml umbrel/docker-compose.yml; do
  sed -i -e "/slandr-livekit:/!s/\(slandr-[a-z-]*:\)$v\b/\1$version/g" -e "s/\(SLANDR_TAG: [\$]{SLANDR_TAG:-\)$v}/\1$version}/" \
    -e "s/\(SLANDR_TAG: \)$v\$/\1$version/" -e "s/\(:-\)$v}/\1$version}/g" "$here/$f"
done
sed -i "s/^version: \"$v\"\$/version: \"$version\"/" "$here/umbrel/umbrel-app.yml"
sed -i "s/^  version: '$v'\$/  version: '$version'/" "$here/casaos/docker-compose.yml"
sed -i "s/^  \"version\": \"$v\",\$/  \"version\": \"$version\",/" "$here/dokploy/meta.json"
echo "The templates name Slandr $version."
